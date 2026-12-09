import { afterEach, expect, it, vi } from 'vitest'
import type { AgentLaunchSurface } from '../../../shared/agent-launch/contracts/agent-launch-surface'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { PluginHostParams } from '../../../shared/plugins/workers/plugin-host-api'
import { resolveStructuredAgentSessionCreateSupport } from '../../native-chat/agent-launch/structured-agent-session-create-support'
import { onJournalReceiptCommitted } from '../../native-chat/agent-session-journal/writing/journal-row-writer'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createRestTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { isWithheldOpeningMessage } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-opening-withdrawal'
import { stopStructuredAgentSessionRuntime } from '../../runtime/agent-session/installation/structured-agent-session-runtime'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AGENT_LAUNCH_METHODS } from '../../runtime/rpc/methods/agent-launch/agent-launch'
import { admitStructuredSessionTabPublication } from '../../runtime/session-tabs/chat/structured-session-tab-publication'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import { clearPluginOpenedTerminals } from '../workers/host-api/plugin-opened-terminals'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import { pluginRuntimeRpc } from './plugin-runtime-rpc'
import { createPluginServiceHostCall } from './plugin-service-host-call'

const plugin = 'test.launcher'
const workspaceId = 'fixture-worktree'
const terminalId = 'term_fixture'
const prompt = 'Summarize this workspace'

afterEach(() => {
  setStructuredAgentSessionHost(null)
  clearPluginOpenedTerminals(plugin)
  vi.restoreAllMocks()
})

function launchFixture({
  pauseBeforeSpawn = false,
  pauseBeforePrompt = false,
  pauseDuringChatPreparation = false,
  preferChat = true,
  connectionId = null,
  host = null
}: {
  pauseBeforeSpawn?: boolean
  pauseBeforePrompt?: boolean
  pauseDuringChatPreparation?: boolean
  preferChat?: boolean
  connectionId?: string | null
  host?: StructuredAgentSessionHost | null
} = {}) {
  const controller = new AbortController()
  const paused = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const settled = Promise.withResolvers<void>()
  const terminals: string[] = []
  const writtenPrompts: string[] = []
  const publishedChats: { sessionId: string; activate?: boolean }[] = []
  let approved = true

  const location: AgentSessionExecutionLocation = {
    workspaceId,
    workspaceKind: 'git-worktree',
    executionHostId: connectionId ? `ssh:${connectionId}` : 'local',
    wslDistro: null
  }
  const runtime = {
    getRuntimeId: () => 'fixture-runtime',
    requireStore: () => ({ getSettings: () => ({ nativeChatProviders: { codex: preferChat } }) }),
    getStructuredAgentSessionCreateSupport: vi.fn(async () =>
      resolveStructuredAgentSessionCreateSupport({
        location,
        adapterSupportsCreate: connectionId === null
      })
    ),
    resolveStructuredAgentSessionCreateIntent: async ({
      envelope,
      agent
    }: Parameters<OrcaRuntimeService['resolveStructuredAgentSessionCreateIntent']>[0]) => {
      if (pauseDuringChatPreparation) {
        paused.resolve()
        await resume.promise
      }
      return {
        envelope,
        agent,
        provider: agent,
        location,
        runtimeKind: 'native' as const,
        accountHome: { variable: 'CODEX_HOME', path: '/fixture-codex' }
      }
    },
    ensureStructuredAgentSessionHost: vi.fn(async () => {
      if (!host) {
        throw new Error('fixture has no chat host')
      }
      setStructuredAgentSessionHost(host)
    }),
    publishStructuredAgentSessionTab: async (
      tab: Parameters<OrcaRuntimeService['publishStructuredAgentSessionTab']>[0]
    ) => {
      await admitStructuredSessionTabPublication(tab, async () => {})
      publishedChats.push({ sessionId: tab.sessionId, activate: tab.activate })
    },
    showTerminalWorkspaceLaunchScope: async () => {
      if (pauseBeforeSpawn) {
        paused.resolve()
        await resume.promise
      }
      return { id: workspaceId, path: '/fixture-worktree', connectionId }
    },
    createTerminal: async (selector: string) => {
      terminals.push(selector)
      return { handle: terminalId }
    },
    tabListHolderOf: async () => undefined,
    teammateChatList: () => undefined,
    bots: { list: () => [] },
    waitForFreshWorkerComposer: async () => {
      if (pauseBeforePrompt) {
        paused.resolve()
        await resume.promise
      }
      return { satisfied: true }
    },
    subscribeToTerminalData: () => () => {},
    readLaunchedAgentForeground: async () => 'agent',
    sendTerminalAgentPrompt: async (
      _handle: string,
      text: string,
      options: Parameters<OrcaRuntimeService['sendTerminalAgentPrompt']>[2]
    ) => {
      await options?.beforeWrite?.('fixture-pty')
      writtenPrompts.push(text)
      return { accepted: true }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies the runtime methods reached by terminal launch.
  const callRuntime = pluginRuntimeRpc(
    runtime as unknown as OrcaRuntimeService,
    AGENT_LAUNCH_METHODS
  )
  const services = bindPluginHostServices({
    pluginsDataDir: '',
    delegate: {
      callRuntime: (...args) => callRuntime(...args).finally(settled.resolve),
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false })
    }
  })
  const hostCall = createPluginServiceHostCall(() => ({
    grantedCapabilities: ['agent:launch'],
    services,
    audit: { record: async () => undefined },
    scope: {
      signal: controller.signal,
      assertActive() {
        if (!approved) {
          throw pluginHostCallRevoked()
        }
      }
    }
  }))
  return {
    launch: (firstPrompt?: string, surface?: PluginHostParams<'agent.launch'>['surface']) =>
      hostCall(
        plugin,
        'agent.launch',
        {
          workspaceId,
          agent: 'codex',
          ...(firstPrompt === undefined ? {} : { prompt: firstPrompt }),
          ...(surface ? { surface } : {})
        },
        'worker'
      ),
    launchNative: (surface?: AgentLaunchSurface, firstPrompt?: string) =>
      callRuntime('agent.launch', {
        target: { kind: 'existing', worktree: `id:${workspaceId}` },
        agent: 'codex',
        ...(surface ? { surface } : {}),
        ...(firstPrompt ? { prompt: { text: firstPrompt, delivery: 'submit' } } : {}),
        presentation: 'background'
      }),
    revoke: () => {
      approved = false
    },
    abort: () => controller.abort(),
    paused: paused.promise,
    resume: resume.resolve,
    settled: settled.promise,
    probeChatSupport: runtime.getStructuredAgentSessionCreateSupport,
    ensureChatHost: runtime.ensureStructuredAgentSessionHost,
    terminals,
    writtenPrompts,
    publishedChats
  }
}

it('opens a promptless legacy terminal and returns its handle when Chat is preferred', async () => {
  const fixture = launchFixture()
  await expect(fixture.launch()).resolves.toEqual({ ok: true, value: { terminalId } })
  await fixture.settled
  expect(fixture.terminals).toEqual([`id:${workspaceId}`])
  expect(fixture.writtenPrompts).toEqual([])
})

it('returns the legacy terminal handle before delivering a prompt under Chat preference', async () => {
  const fixture = launchFixture()
  await expect(fixture.launch(prompt)).resolves.toEqual({ ok: true, value: { terminalId } })
  await fixture.settled
  expect(fixture.terminals).toEqual([`id:${workspaceId}`])
  expect(fixture.writtenPrompts).toEqual([prompt])
})

it('keeps explicit terminal launches promptless, and follows CLI preference on opt-in', async () => {
  await expect(launchFixture().launch(undefined, 'terminal')).resolves.toEqual({
    ok: true,
    value: { terminalId }
  })
  await expect(
    launchFixture({ preferChat: false }).launch(undefined, 'preferred')
  ).resolves.toEqual({
    ok: true,
    value: { terminalId }
  })
  await expect(launchFixture().launchNative('terminal')).resolves.toMatchObject({
    outcome: { kind: 'terminal', handle: terminalId }
  })
})

it.each(['chat', 'preferred'] as const)(
  'requires a prompt when %s opens Chat for a plugin',
  async (surface) => {
    const fixture = launchFixture()
    await expect(fixture.launch(undefined, surface)).resolves.toMatchObject({
      ok: false,
      code: 'invalid_params'
    })
    expect(fixture.terminals).toEqual([])
    expect(fixture.publishedChats).toEqual([])
  }
)

it.each([
  { surface: 'chat', preferChat: false },
  { surface: 'preferred', preferChat: true }
] as const)(
  'launches a background plugin Chat with its opening prompt via $surface',
  async ({ surface, preferChat }) => {
    const rig = await createRestTestRig()
    vi.spyOn(Date, 'now').mockReturnValue(rig.clock.now)
    try {
      const fixture = launchFixture({ host: rig.host, preferChat })
      await expect(fixture.launch(prompt, surface)).resolves.toEqual({
        ok: true,
        value: { sessionId: expect.any(String) }
      })
      expect(fixture.publishedChats).toEqual([{ sessionId: expect.any(String), activate: false }])
      expect(rig.store.listVisibleSessionIds()).toEqual(
        fixture.publishedChats.map(({ sessionId }) => sessionId)
      )
      await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledOnce())
      expect(fixture.terminals).toEqual([])
    } finally {
      await rig.dispose()
    }
  }
)

it.each(['chat', undefined] as const)(
  'keeps native Chat routing for surface %s',
  async (surface) => {
    const rig = await createRestTestRig()
    vi.spyOn(Date, 'now').mockReturnValue(rig.clock.now)
    try {
      const fixture = launchFixture({ host: rig.host, preferChat: surface === undefined })
      await expect(fixture.launchNative(surface, prompt)).resolves.toMatchObject({
        outcome: { kind: 'structured', sessionId: expect.any(String) },
        prompt: { outcome: 'journaled' }
      })
      expect(fixture.terminals).toEqual([])
    } finally {
      await rig.dispose()
    }
  }
)

it('preserves remote terminal handles and refuses explicit Chat when the host cannot start it', async () => {
  const fixture = launchFixture({ connectionId: 'fixture-ssh' })
  for (const surface of [undefined, 'terminal', 'preferred'] as const) {
    await expect(fixture.launch(undefined, surface)).resolves.toEqual({
      ok: true,
      value: { terminalId }
    })
  }
  await expect(fixture.launch(prompt, 'chat')).resolves.toMatchObject({ ok: false })
  await expect(fixture.launchNative('chat', prompt)).rejects.toMatchObject({
    code: 'agent_launch_surface_unavailable'
  })
  expect(fixture.terminals).toEqual(Array<string>(3).fill(`id:${workspaceId}`))
  expect(fixture.publishedChats).toEqual([])
})

it.each(['abort', 'revoke'] as const)(
  'does not spawn after %s during workspace resolution',
  async (cancellation) => {
    const fixture = launchFixture({ pauseBeforeSpawn: true })
    const launch = fixture.launch()
    await fixture.paused
    fixture[cancellation]()
    fixture.resume()
    await expect(launch).resolves.toMatchObject({ ok: false })
    expect(fixture.terminals).toEqual([])
  }
)

it.each(['abort', 'revoke'] as const)(
  'does not probe Chat support after %s during workspace resolution',
  async (cancellation) => {
    const fixture = launchFixture({ pauseBeforeSpawn: true })
    const launch = fixture.launch(prompt, 'chat')
    await fixture.paused
    fixture[cancellation]()
    fixture.resume()
    await expect(launch).resolves.toMatchObject({ ok: false })
    expect(fixture.probeChatSupport).not.toHaveBeenCalled()
    expect(fixture.terminals).toEqual([])
  }
)

it('withholds the prompt when approval is revoked while the composer opens', async () => {
  const fixture = launchFixture({ pauseBeforePrompt: true })
  await expect(fixture.launch(prompt)).resolves.toEqual({ ok: true, value: { terminalId } })
  await fixture.paused
  fixture.revoke()
  fixture.resume()
  await fixture.settled
  expect(fixture.writtenPrompts).toEqual([])
})

it.each(['abort', 'revoke', 'shutdown'] as const)(
  'refuses an in-flight Chat when %s occurs during preparation',
  async (interruption) => {
    const fixture = launchFixture({ pauseDuringChatPreparation: true })
    const launch = fixture.launch(prompt, 'chat')
    await fixture.paused
    if (interruption === 'shutdown') {
      // Shutdown must finish even while preparation is held. The old launch must not revive afterward.
      await stopStructuredAgentSessionRuntime()
    } else {
      fixture[interruption]()
    }
    fixture.resume()
    await expect(launch).resolves.toMatchObject({ ok: false })
    expect(fixture.ensureChatHost).not.toHaveBeenCalled()
    expect(fixture.terminals).toEqual([])
    expect(fixture.publishedChats).toEqual([])
  }
)

it('withholds the chat tab and prompt when approval is revoked as founding commits', async () => {
  const rig = await createRestTestRig()
  vi.spyOn(Date, 'now').mockReturnValue(rig.clock.now)
  try {
    const fixture = launchFixture({ host: rig.host })
    const create = vi.spyOn(rig.host, 'create')
    const foundingReceipt = rig.store.founding.receipt
    vi.spyOn(rig.store.founding, 'receipt').mockImplementation((request) =>
      onJournalReceiptCommitted(foundingReceipt(request), fixture.revoke)
    )

    await expect(fixture.launch(prompt, 'chat')).resolves.toMatchObject({
      ok: false,
      code: 'consent_required'
    })
    expect(
      rig.store.listRecords().map((record) => rig.store.getSessionTabId(record.sessionId))
    ).toEqual([null])
    expect(fixture.publishedChats).toEqual([])
    expect(rig.adapter.dispatch).not.toHaveBeenCalled()
    const messageId = create.mock.lastCall?.[2]?.firstMessage?.clientMessageId
    expect(messageId && !isWithheldOpeningMessage(messageId)).toBe(true)
  } finally {
    await rig.dispose()
  }
})

it('rechecks approval inside the queued Chat tab write', async () => {
  const rig = await createRestTestRig()
  vi.spyOn(Date, 'now').mockReturnValue(rig.clock.now)
  try {
    const fixture = launchFixture({ host: rig.host })
    const setSessionTabVisibility = rig.store.setSessionTabVisibility.bind(rig.store)
    const queued = vi
      .spyOn(rig.store, 'setSessionTabVisibility')
      .mockImplementationOnce((...args) => {
        const write = setSessionTabVisibility(...args)
        fixture.revoke()
        return write
      })

    await expect(fixture.launch(prompt, 'chat')).resolves.toMatchObject({
      ok: false,
      code: 'consent_required'
    })
    expect(queued).toHaveBeenCalledOnce()
    expect(rig.store.listVisibleSessionIds()).toEqual([])
    expect(fixture.publishedChats).toEqual([])
    expect(rig.adapter.dispatch).not.toHaveBeenCalled()
  } finally {
    await rig.dispose()
  }
})

it('refuses a Chat whose tab visibility cannot be saved and withdraws its prompt', async () => {
  const rig = await createRestTestRig()
  vi.spyOn(Date, 'now').mockReturnValue(rig.clock.now)
  try {
    const fixture = launchFixture({ host: rig.host })
    vi.spyOn(rig.store, 'setSessionTabVisibility').mockRejectedValueOnce(new Error('SQLITE_IOERR'))

    await expect(fixture.launch(prompt, 'chat')).resolves.toMatchObject({ ok: false })
    expect(fixture.publishedChats).toEqual([])
    expect(rig.store.listVisibleSessionIds()).toEqual([])
    expect(rig.adapter.dispatch).not.toHaveBeenCalled()
    expect(fixture.terminals).toEqual([])
  } finally {
    await rig.dispose()
  }
})
