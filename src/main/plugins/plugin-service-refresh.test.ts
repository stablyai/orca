import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pluginHostVersion } from '#shared/plugins/installation/plugin-host-version'
import { PLUGIN_TOOL_OUTCOMES_SINCE } from '#shared/plugins/manifest/plugin-schema-field-docs'
import { PluginService } from './plugin-service'
import type { PluginServiceOptions } from './plugin-service-options'
import { installTestPlugin, type InstalledTestPlugin } from './plugin-service.test-fixture'
import type { PluginRuntimeDelegate } from './workers/host-api/plugin-host-service-bindings'
import type * as DeclarativeContentIntegrity from './artifacts/plugin-declarative-content-integrity'
import {
  messageFixture,
  target
} from '../native-chat/agent-session-journal/writing/journal-sql-message.test-fixture'
import { codexJournalItem } from '../codex/structured/items/codex-structured-item-translation'
import { PiRpcMessages } from '../pi/rpc/rpc-messages'
import { PiRpcContextUsage } from '../pi/rpc/rpc-context-usage'
import { createPluginToolForwarder } from './events/plugin-agent-tool-event'
import { decideItem } from '../native-chat/agent-session-timeline/provider-timeline-item-decisions'
import { ProviderTimelineRows } from '../native-chat/agent-session-timeline/provider-timeline-rows'
import { ProviderTimelineState } from '../native-chat/agent-session-timeline/provider-timeline-state'
import { createLegacyProviderTimelineIdentityScheme } from '../native-chat/agent-session-timeline/provider-timeline-identity'
import type { JournalWriterStep } from '../native-chat/agent-session-journal/writing/journal-writer-step'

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

describe('PluginService refresh approval continuity', () => {
  it('publishes a reused tool ID once per turn and attempt even after a running replay', async () => {
    const { db, commitCommands, published } = messageFixture()
    try {
      const tool = (
        turnItemId: string,
        state: 'running' | 'completed',
        attempt = 1
      ): JournalWriterStep => ({
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: 'reused' },
        body: { kind: 'tool-call', name: 'shell', input: {}, state },
        options: { fence: 1, attempt, turnScope: { kind: 'turn', turnItemId } },
        reservedBytes: 4096
      })
      const steps = [
        tool('first', 'completed'),
        tool('second', 'completed'),
        tool('second', 'completed'),
        tool('second', 'running'),
        tool('second', 'completed'),
        tool('second', 'running', 2),
        tool('second', 'completed', 2)
      ]
      await commitCommands([{ target, operation: { kind: 'steps', steps } }])
      expect(
        published[0].publication!.toolCompletions?.map((call) => [
          call.turnItemId,
          call.attempt,
          call.sequence
        ])
      ).toEqual([
        ['first', 1, 11],
        ['second', 1, 12],
        ['second', 2, 17]
      ])
    } finally {
      db.close()
    }
  })

  it('delivers only live tool outcomes to approved readers without disclosing chat content', async () => {
    const userDataPath = await createUserDataPath()
    const panel = (id: string, kind: string, orca: string) =>
      installTestPlugin(
        userDataPath,
        {
          id,
          manifestVersion: 2,
          execution: 'sandboxed-ui',
          engines: { orca },
          capabilities: [{ kind }],
          contributes: { panels: [{ id: 'example', title: 'Example', entry: 'panel.html' }] }
        },
        { 'panel.html': '<script>orca.on("agent.tool.completed", () => {})</script>' }
      )
    const alpha = await panel('alpha', 'tool-outcomes:read', `>=${PLUGIN_TOOL_OUTCOMES_SINCE}`)
    const other = await panel('other', 'agent:read', '>=1.4.245')
    const consents: Record<string, string> = {
      [alpha.pluginKey]: alpha.consentFingerprint,
      [other.pluginKey]: other.consentFingerprint
    }
    const service = createService(userDataPath, {
      hostVersion: pluginHostVersion('1.4.214'),
      getPluginConsents: () => consents
    })
    const { db, commitCommands, published } = messageFixture()
    const forward = createPluginToolForwarder(service, { getWorktreeMeta: () => undefined })
    try {
      await service.initialize()
      const chat = {
        sessionId: 'chat',
        workspaceId: 'folder:example',
        agent: 'codex',
        hostId: 'local',
        providerHandle: null
      } as const
      const codex = (status: string, exitCode?: number): JournalWriterStep => ({
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: 'private-id' },
        body: codexJournalItem({
          type: 'commandExecution',
          id: 'private-id',
          command: 'private input',
          cwd: '/private',
          aggregatedOutput: 'private output',
          status,
          exitCode
        }).body!,
        options: { fence: 1, turnScope: { kind: 'thread' } },
        reservedBytes: 4096
      })
      const pi = new PiRpcMessages('g', new PiRpcContextUsage())
      const session = { agent: 'pi', sessionId: target.sessionId, generation: 'g' } as const
      const rows = new ProviderTimelineRows({
        scheme: createLegacyProviderTimelineIdentityScheme(session),
        namespace: target.sessionId,
        generation: 'g'
      })
      const state = new ProviderTimelineState()
      const piEnd = (
        id: string,
        isError?: boolean,
        exit_code?: number,
        recovered?: true
      ): JournalWriterStep => {
        const end = pi.tool({
          type: 'tool_execution_end',
          toolName: 'bash',
          toolCallId: id,
          result: { structuredContent: { exit_code, output: 'private result' } },
          isError
        })[0]
        if (end?.type !== 'item.close') {
          throw new Error('Pi did not close the tool')
        }
        const decision = decideItem(
          { context: { ...session, rows }, state, serial: state.serials().next },
          end
        )
        const { resolution, reservedBytes, options } = decision.writes![0]
        return {
          kind: 'resolved-item',
          resolution,
          reservedBytes,
          options: { ...options, fence: 1, recovered }
        }
      }
      await commitCommands([
        {
          target,
          operation: {
            kind: 'steps',
            steps: [codex('inProgress'), codex('completed', 7), codex('completed', 7)]
          }
        },
        {
          target,
          operation: {
            kind: 'steps',
            steps: [
              piEnd('pi', false, 0),
              piEnd('restored', false, 0, true),
              piEnd('missing'),
              piEnd('error', true, 2)
            ]
          }
        }
      ])
      const events: unknown[] = []
      await service.panelBridge.open(
        { id: 'observer', surface: 'panel', contributionId: 'example' },
        alpha.pluginKey,
        (push) => {
          if (push.kind === 'event') {
            events.push(push.payload)
          }
        }
      )
      await service.panelBridge.open(
        { id: 'other', surface: 'panel', contributionId: 'example' },
        other.pluginKey,
        () => {}
      )
      await service.panelBridge.subscribe(other.pluginKey, 'other', 'agent.status.changed')
      await expect(
        service.panelBridge.subscribe(other.pluginKey, 'other', 'agent.tool.completed')
      ).rejects.toMatchObject({ code: 'capability_denied' })
      const codexCalls = published[0].publication!.toolCompletions!
      forward(chat, target.epoch, codexCalls)
      await service.panelBridge.subscribe(alpha.pluginKey, 'observer', 'agent.tool.completed')
      forward(chat, target.epoch, codexCalls)
      forward(chat, target.epoch, codexCalls)
      forward({ ...chat, sessionId: 'second' }, target.epoch, codexCalls)
      forward(
        { ...chat, agent: 'pi', workspaceId: 'repo::/private' },
        target.epoch,
        published[1].publication!.toolCompletions!
      )
      delete consents[alpha.pluginKey]
      forward({ ...chat, sessionId: 'revoked' }, target.epoch, codexCalls)
      const first = {
        agent: 'codex',
        chatId: 'chat',
        workspaceId: 'folder:example',
        callId: '5c05ebc886e14cc6caecfe11c48b24cbeed8596a35962f99eb0987b5d2024829',
        cursor: { epoch: 'epoch', sequence: 12, index: 0 },
        tool: 'shell',
        outcome: 'failed',
        exitCode: 7
      }
      const piCall = {
        agent: 'pi',
        chatId: 'chat',
        callId: expect.stringMatching(/^[a-f0-9]{64}$/),
        tool: 'bash'
      }
      expect(events).toEqual([
        first,
        { ...first, chatId: 'second', callId: expect.not.stringMatching(first.callId) },
        {
          ...piCall,
          cursor: { epoch: 'epoch', sequence: 14, index: 0 },
          outcome: 'completed',
          exitCode: 0
        },
        { ...piCall, cursor: { epoch: 'epoch', sequence: 16, index: 0 }, outcome: 'unverifiable' },
        {
          ...piCall,
          cursor: { epoch: 'epoch', sequence: 17, index: 0 },
          outcome: 'failed',
          exitCode: 2
        }
      ])
    } finally {
      db.close()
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

  // The files would change while the app goes, with nobody left to finish it.
  it('replaces no version when Orca quits while a chat post is under way', async () => {
    const { service, alpha } = await createApprovedService()
    const post = Promise.withResolvers<() => void>()
    const chat = { apps: [], connect: vi.fn(), holdPosts: () => post.promise }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replacing reads only `chat`.
    vi.spyOn(service, 'runningWorker').mockReturnValue({ chat } as never)
    const replace = vi.fn(async () => undefined)
    const replaced = service.replaceVersion(alpha.pluginKey, replace)
    const quit = service.dispose()
    post.resolve(() => undefined)
    await expect(replaced).rejects.toThrow('quitting')
    await quit
    expect(replace).not.toHaveBeenCalled()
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
