import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isInvalidDiscoveredPlugin } from './discovery/plugin-discovery'
import { PluginService } from './plugin-service'
import type { PluginServiceOptions } from './plugin-service-options'
import {
  installTestPlugin,
  testPluginManifest,
  type InstalledTestPlugin
} from './plugin-service.test-fixture'
import type { PluginRuntimeDelegate } from './workers/host-api/plugin-host-service-bindings'
import type { PluginWorkerHandle } from './workers/parent-process/plugin-host-process-types'
import type { PluginWorkerFactory } from './workers/worker-supervision/plugin-worker-startup'
import { installPluginResidentWorkerWarmer } from './workers/worker-admission/plugin-resident-worker'
import type * as DeclarativeContentIntegrity from './artifacts/plugin-declarative-content-integrity'

type VerificationHold = { entered: () => void; release: Promise<void> }

const declarativeVerification = vi.hoisted(() => {
  const state: { hold: VerificationHold | null } = { hold: null }
  return state
})

vi.mock('./artifacts/plugin-declarative-content-integrity', async (importOriginal) => {
  const actual = await importOriginal<typeof DeclarativeContentIntegrity>()
  return {
    ...actual,
    verifyDeclarativePluginContent: async (
      ...args: Parameters<typeof actual.verifyDeclarativePluginContent>
    ) => {
      const hold = declarativeVerification.hold
      if (hold) {
        declarativeVerification.hold = null
        hold.entered()
        await hold.release
      }
      return actual.verifyDeclarativePluginContent(...args)
    }
  }
})

const roots: string[] = []

const WORKER_PLUGIN_MANIFEST = {
  main: 'worker.js',
  contributes: { events: [{ on: 'agent.status.changed' }] },
  capabilities: [{ kind: 'storage:own' }, { kind: 'agent:read' }]
}

async function createUserDataPath(): Promise<string> {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-plugin-refresh-'))
  roots.push(userDataPath)
  return userDataPath
}

function installPlugin(
  userDataPath: string,
  id: string,
  options: { version?: string; workerBody?: string } = {}
): Promise<InstalledTestPlugin> {
  return installTestPlugin(
    userDataPath,
    { id, version: options.version ?? '1.0.0', ...WORKER_PLUGIN_MANIFEST },
    { 'worker.js': options.workerBody ?? 'export default async function () {}' }
  )
}

function createService(
  userDataPath: string,
  overrides: Partial<PluginServiceOptions>
): PluginService {
  const service = new PluginService({
    userDataPath,
    hostVersion: '1.4.0',
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: () => ({}),
    getDevPluginPaths: () => [],
    ...overrides
  })
  service.setRuntimeDelegate(createRuntimeDelegate())
  return service
}

async function createApprovedService(
  overrides: (alpha: InstalledTestPlugin) => Partial<PluginServiceOptions> = () => ({})
): Promise<{ service: PluginService; alpha: InstalledTestPlugin }> {
  const userDataPath = await createUserDataPath()
  const alpha = await installPlugin(userDataPath, 'alpha')
  const service = createService(userDataPath, {
    getPluginConsents: () => ({ [alpha.pluginKey]: alpha.consentFingerprint }),
    ...overrides(alpha)
  })
  await service.initialize()
  return { service, alpha }
}

function storageGet(service: PluginService, pluginKey: string) {
  return service.executeHostCall(pluginKey, 'storage.get', { key: 'x' }, 'worker')
}

function createRuntimeDelegate(): PluginRuntimeDelegate {
  return {
    resolveActiveWorktreeContext: async () => null,
    listTerminals: async () => ({ terminals: [] }),
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: true })
  }
}

function createFakeWorkerFactory(): {
  factory: PluginWorkerFactory
  deliverEvent: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  starts: () => number
} {
  const deliverEvent = vi.fn()
  const dispose = vi.fn(async () => undefined)
  let starts = 0
  const factory: PluginWorkerFactory = async () => {
    starts += 1
    const handle: PluginWorkerHandle = {
      commands: [],
      invokeCommand: async () => undefined,
      deliverEvent,
      requestFromPanel: async () => undefined,
      runHook: async () => undefined,
      notifyDataChanged: () => undefined,
      lastActivityAt: () => 0,
      inFlightCount: () => 0,
      dispose,
      kill: () => undefined,
      onExit: () => undefined
    }
    return handle
  }
  return { factory, deliverEvent, dispose, starts: () => starts }
}

function pauseNextContentPackReconcile(service: PluginService): {
  entered: Promise<void>
  release: () => void
} {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const original = service.contentPacks.reconcile.bind(service.contentPacks)
  let paused = false
  vi.spyOn(service.contentPacks, 'reconcile').mockImplementation(async (...args) => {
    if (!paused) {
      paused = true
      entered.resolve()
      await gate.promise
    }
    return original(...args)
  })
  return { entered: entered.promise, release: gate.resolve }
}

/** Pauses inside content verification, after reconcile has cleared the previous content errors. */
function pauseNextDeclarativeVerification(): { entered: Promise<void>; release: () => void } {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  declarativeVerification.hold = { entered: entered.resolve, release: gate.promise }
  return { entered: entered.promise, release: gate.resolve }
}

const AGENT_STATUS_PAYLOAD = {
  workspaceId: 'ws-1',
  paneKey: 'pane-1',
  state: 'working' as const,
  receivedAt: 1_700_000_000_000
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

/** A dev folder plugin, approved and reconciled, with its folder still loaded. */
async function createApprovedDevService(overrides: Partial<PluginServiceOptions> = {}): Promise<{
  service: PluginService
  pluginKey: string
  unloadDevFolder: () => void
}> {
  const userDataPath = await createUserDataPath()
  const devDir = join(userDataPath, 'dev-alpha')
  await mkdir(devDir)
  await writeFile(
    join(devDir, 'orca-plugin.json'),
    JSON.stringify(testPluginManifest({ id: 'alpha', ...WORKER_PLUGIN_MANIFEST }))
  )
  await writeFile(join(devDir, 'worker.js'), 'export default async function () {}')
  let devPaths = [devDir]
  const consents: Record<string, string> = {}
  const service = createService(userDataPath, {
    getPluginConsents: () => consents,
    getDevPluginPaths: () => devPaths,
    ...overrides
  })
  await service.initialize()
  const plugin = service.getDiscovered().find((candidate) => candidate.isDev)
  if (!plugin || isInvalidDiscoveredPlugin(plugin)) {
    throw new Error('dev plugin was not discovered')
  }
  consents[plugin.pluginKey] = plugin.consentFingerprint
  await service.reconcileActivationState()
  return {
    service,
    pluginKey: plugin.pluginKey,
    unloadDevFolder: () => {
      devPaths = []
    }
  }
}

const approvedServiceFactories = {
  installed: async (workerFactory: PluginWorkerFactory) => {
    const { service, alpha } = await createApprovedService(() => ({ workerFactory }))
    return { service, pluginKey: alpha.pluginKey }
  },
  dev: (workerFactory: PluginWorkerFactory) => createApprovedDevService({ workerFactory })
}

describe('PluginService refresh approval continuity', () => {
  it.each([
    ['installed', 'refresh'],
    ['installed', 'reconcileActivationState'],
    ['dev', 'refresh']
  ] as const)(
    'keeps an already-reconciled approved %s plugin active during %s()',
    async (kind, trigger) => {
      const { factory, deliverEvent } = createFakeWorkerFactory()
      const { service, pluginKey } = await approvedServiceFactories[kind](factory)

      const { entered, release } = pauseNextContentPackReconcile(service)
      const running = service[trigger]()
      await entered
      try {
        expect(await storageGet(service, pluginKey)).toEqual({ ok: true, value: { value: null } })
        service.emitEvent('agent.status.changed', AGENT_STATUS_PAYLOAD)
        await vi.waitFor(() =>
          expect(deliverEvent).toHaveBeenCalledWith('agent.status.changed', AGENT_STATUS_PAYLOAD)
        )
      } finally {
        release()
        await running
        await service.dispose()
      }
    }
  )

  it('denies a dev plugin whose folder is unloaded mid-refresh', async () => {
    const { service, pluginKey, unloadDevFolder } = await createApprovedDevService()
    const { entered, release } = pauseNextContentPackReconcile(service)
    const refreshing = service.refresh()
    await entered
    try {
      unloadDevFolder()
      expect(service.findApprovedPlugin(pluginKey)).toBeNull()
      expect(service.findApprovedPlugin(pluginKey, true)).toBeNull()
    } finally {
      release()
      await refreshing
      await service.dispose()
    }
  })

  it('holds newly discovered and updated plugins unapproved until reconciliation completes', async () => {
    const userDataPath = await createUserDataPath()
    const alpha = await installPlugin(userDataPath, 'alpha')
    const consents: Record<string, string> = { [alpha.pluginKey]: alpha.consentFingerprint }
    const service = createService(userDataPath, {
      getPluginConsents: () => ({ ...consents })
    })
    await service.initialize()

    // Install a new plugin (bravo) and upgrade alpha to a new revision.
    const alphaV2 = await installPlugin(userDataPath, 'alpha', {
      version: '2.0.0',
      workerBody: 'export default async function () { return 2 }'
    })
    const bravo = await installPlugin(userDataPath, 'bravo')
    consents[alphaV2.pluginKey] = alphaV2.consentFingerprint
    consents[bravo.pluginKey] = bravo.consentFingerprint

    const { entered, release } = pauseNextContentPackReconcile(service)
    const refreshing = service.refresh()
    await entered
    try {
      for (const plugin of [alphaV2, bravo]) {
        expect(service.findValidPlugin(plugin.pluginKey)?.contentHash).toBe(plugin.contentHash)
        expect(await storageGet(service, plugin.pluginKey)).toMatchObject({
          ok: false,
          code: 'consent_required'
        })
      }
    } finally {
      release()
      await refreshing
    }
    try {
      for (const plugin of [alphaV2, bravo]) {
        expect(await storageGet(service, plugin.pluginKey)).toMatchObject({ ok: true })
      }
    } finally {
      await service.dispose()
    }
  })

  it('denies disabled, consent-revoked, and kill-listed plugins immediately mid-refresh', async () => {
    let enabled = true
    let disabled: string[] = []
    let consentRevoked = false
    let killed = false
    const { service, alpha } = await createApprovedService((installed) => ({
      isPluginSystemEnabled: () => enabled,
      getDisabledPlugins: () => disabled,
      getPluginConsents: () =>
        consentRevoked ? {} : { [installed.pluginKey]: installed.consentFingerprint },
      getPluginKillListEntry: (key) =>
        killed ? { pluginKey: key, reason: 'revoked in test' } : null
    }))

    const { entered, release } = pauseNextContentPackReconcile(service)
    const refreshing = service.refresh()
    await entered
    const expectDenied = async () => {
      expect(await storageGet(service, alpha.pluginKey)).toMatchObject({
        ok: false,
        code: 'consent_required'
      })
    }
    try {
      expect(await storageGet(service, alpha.pluginKey)).toMatchObject({ ok: true })

      disabled = [alpha.pluginKey]
      expect(service.wantsEvent('agent.status.changed')).toBe(false)
      await expectDenied()

      disabled = []
      consentRevoked = true
      await expectDenied()

      consentRevoked = false
      killed = true
      await expectDenied()

      killed = false
      enabled = false
      await expectDenied()
    } finally {
      release()
      await refreshing.catch(() => undefined)
      await service.dispose()
    }
  })

  it('fails closed and clears cached revisions if contentPacks.reconcile() throws', async () => {
    const { service, alpha } = await createApprovedService()
    expect(await storageGet(service, alpha.pluginKey)).toMatchObject({ ok: true })

    vi.spyOn(service.contentPacks, 'reconcile').mockRejectedValueOnce(new Error('reconcile boom'))
    await expect(service.refresh()).rejects.toThrow('reconcile boom')
    try {
      expect(await storageGet(service, alpha.pluginKey)).toMatchObject({
        ok: false,
        code: 'consent_required'
      })
    } finally {
      await service.dispose()
    }
  })

  it('keeps a plugin whose content verification failed denied mid-refresh', async () => {
    const userDataPath = await createUserDataPath()
    const alpha = await installTestPlugin(
      userDataPath,
      {
        id: 'alpha',
        capabilities: [{ kind: 'storage:own' }],
        contributes: {
          commands: [{ id: 'alpha.open', title: 'Open', action: 'sidebar.left.toggle' }],
          keybindings: [{ command: 'alpha.open', key: 'CmdOrCtrl+Shift+9' }]
        }
      },
      { 'payload.txt': 'original' }
    )
    await writeFile(join(alpha.rootDir, 'payload.txt'), 'tampered after install')
    const service = createService(userDataPath, {
      getPluginConsents: () => ({ [alpha.pluginKey]: alpha.consentFingerprint })
    })
    await service.initialize()
    expect(service.activationError(alpha.pluginKey)).toContain('declarative content changed')

    const { entered, release } = pauseNextDeclarativeVerification()
    const refreshing = service.refresh()
    await entered
    try {
      // Reconcile cleared the content error before re-verifying, so it cannot deny the plugin here.
      expect(service.activationError(alpha.pluginKey)).toBeNull()
      expect(service.findApprovedPlugin(alpha.pluginKey)).toBeNull()
      expect(await storageGet(service, alpha.pluginKey)).toMatchObject({
        ok: false,
        code: 'consent_required'
      })
    } finally {
      release()
      await refreshing
      await service.dispose()
    }
  })

  it('does not keep a plugin approved mid-refresh when consent arrived after verification began', async () => {
    const userDataPath = await createUserDataPath()
    const alpha = await installTestPlugin(
      userDataPath,
      { id: 'alpha', capabilities: [{ kind: 'storage:own' }] },
      {}
    )
    const bravo = await installPlugin(userDataPath, 'bravo')
    const consents: Record<string, string> = { [bravo.pluginKey]: bravo.consentFingerprint }
    const service = createService(userDataPath, { getPluginConsents: () => ({ ...consents }) })
    await service.initialize()

    const verifying = pauseNextDeclarativeVerification()
    const reconciling = service.reconcileActivationState()
    await verifying.entered
    consents[alpha.pluginKey] = alpha.consentFingerprint
    verifying.release()
    await reconciling

    const { entered, release } = pauseNextContentPackReconcile(service)
    const refreshing = service.refresh()
    await entered
    try {
      expect(service.findApprovedPlugin(alpha.pluginKey)).toBeNull()
    } finally {
      release()
      await refreshing
      await service.dispose()
    }
  })
})

describe('PluginService failed content-pack pass', () => {
  const triggers = ['refresh', 'reconcileActivationState'] as const

  it.each(triggers)('stops a disabled plugin worker when %s() fails', async (trigger) => {
    const { factory, dispose } = createFakeWorkerFactory()
    let disabled: string[] = []
    const { service, alpha } = await createApprovedService(() => ({
      workerFactory: factory,
      getDisabledPlugins: () => disabled
    }))
    try {
      service.emitEvent('agent.status.changed', AGENT_STATUS_PAYLOAD)
      await vi.waitFor(() => expect(service.workerState(alpha.pluginKey).state).toBe('running'))

      disabled = [alpha.pluginKey]
      const boom = new Error('reconcile boom')
      vi.spyOn(service.contentPacks, 'reconcile').mockRejectedValueOnce(boom)
      await expect(service[trigger]()).rejects.toBe(boom)
      expect(dispose).toHaveBeenCalledTimes(1)
      expect(service.workerState(alpha.pluginKey).state).not.toBe('running')
    } finally {
      await service.dispose()
    }
  })

  it('rejects with the content-pack error even when a change listener throws', async () => {
    const { service } = await createApprovedService()
    service.onChanged(() => {
      throw new Error('listener boom')
    })
    const boom = new Error('reconcile boom')
    vi.spyOn(service.contentPacks, 'reconcile').mockRejectedValueOnce(boom)
    try {
      await expect(service.reconcileActivationState()).rejects.toBe(boom)
    } finally {
      await service.dispose()
    }
  })

  it.each(triggers)(
    'keeps a lazy worker stopped while failed and restarts it on the next event after %s()',
    async (trigger) => {
      const { factory, starts } = createFakeWorkerFactory()
      const { service, alpha } = await createApprovedService(() => ({ workerFactory: factory }))
      try {
        service.emitEvent('agent.status.changed', AGENT_STATUS_PAYLOAD)
        await vi.waitFor(() => expect(starts()).toBe(1))

        vi.spyOn(service.contentPacks, 'reconcile').mockRejectedValueOnce(new Error('boom'))
        await expect(service[trigger]()).rejects.toThrow('boom')
        service.emitEvent('agent.status.changed', AGENT_STATUS_PAYLOAD)
        expect(service.workerState(alpha.pluginKey).state).toBe('inactive')

        await service[trigger]()
        expect(starts()).toBe(1)
        service.emitEvent('agent.status.changed', AGENT_STATUS_PAYLOAD)
        await vi.waitFor(() => expect(starts()).toBe(2))
        expect(service.workerState(alpha.pluginKey).state).toBe('running')
      } finally {
        await service.dispose()
      }
    }
  )

  it.each(triggers)('restarts a resident worker after a failed %s() recovers', async (trigger) => {
    const { factory, starts } = createFakeWorkerFactory()
    const userDataPath = await createUserDataPath()
    const alpha = await installTestPlugin(
      userDataPath,
      {
        id: 'alpha',
        main: 'worker.js',
        contributes: { statusBarItems: [{ id: 'mode', text: 'Mode' }] },
        capabilities: [{ kind: 'storage:own' }]
      },
      { 'worker.js': 'export default async function () {}' }
    )
    const service = createService(userDataPath, {
      workerFactory: factory,
      getPluginConsents: () => ({ [alpha.pluginKey]: alpha.consentFingerprint })
    })
    installPluginResidentWorkerWarmer(service)
    try {
      await service.initialize()
      await vi.waitFor(() => expect(service.workerState(alpha.pluginKey).state).toBe('running'))

      const boom = new Error('reconcile boom')
      vi.spyOn(service.contentPacks, 'reconcile').mockRejectedValueOnce(boom)
      await expect(service[trigger]()).rejects.toBe(boom)
      expect(service.workerState(alpha.pluginKey).state).toBe('inactive')

      await service[trigger]()
      await vi.waitFor(() => expect(service.workerState(alpha.pluginKey).state).toBe('running'))
      expect(starts()).toBe(2)
    } finally {
      await service.dispose()
    }
  })
})
