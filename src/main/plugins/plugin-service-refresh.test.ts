import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installPluginResidentWorkerWarmer } from './workers/worker-admission/plugin-resident-worker'
import { PluginService } from './plugin-service'
import type { PluginServiceOptions } from './plugin-service-options'
import { installTestPlugin, type InstalledTestPlugin } from './plugin-service.test-fixture'
import type { PluginRuntimeDelegate } from './workers/host-api/plugin-host-service-bindings'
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

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('restarts a status bar worker without a revision change or another request', async () => {
  const userDataPath = await createUserDataPath()
  const { pluginKey, consentFingerprint } = await installTestPlugin(
    userDataPath,
    {
      id: 'status',
      manifestVersion: 2,
      execution: 'trusted-worker',
      engines: { orca: '>=1.4.248' },
      main: 'worker.js',
      contributes: { statusBarItems: [{ id: 'count', text: '0' }] }
    },
    { 'worker.js': 'export default async function () {}' }
  )
  const service = createService(userDataPath, {
    hostVersion: '1.4.248',
    getPluginConsents: () => ({ [pluginKey]: consentFingerprint }),
    workerFactory: async () => ({
      commands: [],
      invokeCommand: vi.fn(),
      deliverEvent: vi.fn(),
      requestFromPanel: vi.fn(),
      runHook: vi.fn(),
      notifyDataChanged: vi.fn(),
      lastActivityAt: Date.now,
      inFlightCount: () => 0,
      dispose: async () => {},
      kill: vi.fn(),
      onExit: vi.fn()
    })
  })
  installPluginResidentWorkerWarmer(service)
  try {
    await service.initialize()
    const plugin = service.findApprovedPlugin(pluginKey)!
    const original = await service.eventDelivery.ensureWorker(plugin)
    await service.restartPlugin(pluginKey)
    expect(service.workerState(pluginKey).state).toBe('running')
    expect(await service.eventDelivery.ensureWorker(plugin)).not.toBe(original)
  } finally {
    await service.dispose()
  }
})

describe('PluginService refresh approval continuity', () => {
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
