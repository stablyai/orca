import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentOpenResult } from '../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { readTestHostJournal } from '../../native-chat/agent-session-journal/journal-observation.test-support'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { RuntimeMobileSessionTabsResult } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { availableRevealWorkspace } from '../session-tabs/chat/structured-workspace-authority.test-fixture'
import type { RpcResponse } from '../rpc/core'
import { RpcDispatcher } from '../rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../rpc/dispatch/dispatcher-stream-options'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import {
  CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY
} from '../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'

const CHAT = testOrcaSessionId('6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')
const ADDRESS = `orca_session_id:${CHAT}`
const TERMINAL_AGENT = testOrcaSessionId('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')
const UNKNOWN = testOrcaSessionId('1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e')
const h = createOrchestrationRpcHarness()
/** `orca agent open --environment <host>`: the paired CLI, which reads chats and moves only its own view. */
const PAIRED_CLI: RpcDispatchStreamingOptions = {
  caller: { kind: 'paired-device', deviceId: 'device-1', agent: true },
  clientKind: 'runtime',
  clientCapabilities: [
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    CLAUDE_STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
    PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY
  ]
}
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined
const unsubscribers: (() => void)[] = []

afterEach(async () => {
  unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe())
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.restoreAllMocks()
})

/** A chat at rest: its tab closed by hand, and no agent of this app running it. */
async function start(
  options: { location?: AgentSessionExecutionLocation; bots?: { folderWorkspaceId: string }[] } = {}
) {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-open-'))
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    ...(options.location ? { location: options.location } : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.host.setSessionTabVisibility(CHAT, false)
  // Orca quits and starts again over the same records: the chat is closed and nothing runs it.
  await current.quitRestartHostProcess()
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a bot's home folder id is read here.
  vi.spyOn(state.runtime.bots, 'list').mockReturnValue((options.bots ?? []) as never)
  vi.spyOn(state.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(state.runtime, 'prepareStructuredAgentSessionRevealWorkspace').mockImplementation(
    availableRevealWorkspace
  )
  // No window owns this host's layout, so nothing here can say where the tab is drawn.
  vi.spyOn(state.runtime, 'currentLocalStructuredSessionPresentation').mockReturnValue(null)
  const focused: { worktreeId: string; sessionId: string }[] = []
  const focusHost = vi
    .spyOn(state.runtime, 'focusLaunchedChatInHostWindow')
    .mockImplementation((worktreeId, sessionId) => {
      focused.push({ worktreeId, sessionId })
      return true
    })
  vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(false)
  vi.spyOn(agentHookServer, 'terminalAgentIdsOfProviderSession').mockResolvedValue([])
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  let rpc = 0
  const open = (
    id: string,
    focus?: true,
    transport?: RpcDispatchStreamingOptions
  ): Promise<RpcResponse> =>
    dispatcher.dispatch(
      {
        id: `rpc-${++rpc}`,
        authToken: 'test-token',
        method: 'agent.open',
        params: { id, ...(focus ? { focus: true } : {}) }
      },
      transport
    )
  const frames = framesFor(state.runtime)
  return { ...state, rig: current, open, focusHost, focused, frames }
}

/** Every session-tabs frame this host sends one paired client. */
function framesFor(runtime: {
  onMobileSessionTabsChanged: (
    listener: (frame: RuntimeMobileSessionTabsResult) => void,
    clientNavigationId?: string,
    clientKind?: 'mobile' | 'runtime'
  ) => () => void
}): (clientNavigationId: string) => RuntimeMobileSessionTabsResult[] {
  return (clientNavigationId) => {
    const received: RuntimeMobileSessionTabsResult[] = []
    unsubscribers.push(
      runtime.onMobileSessionTabsChanged(
        (frame) => received.push(frame),
        clientNavigationId,
        'runtime'
      )
    )
    return received
  }
}

function errorOf(response: RpcResponse): { code: string; message: string; data?: unknown } {
  if (response.ok) {
    throw new Error('expected a refusal')
  }
  return response.error
}

/** The chat's row in this host's own session-tab snapshot, once one exists. */
function chatRow(runtime: {
  mobileSessionTabsByWorktree: Map<
    string,
    {
      snapshotVersion: number
      activeTabId: string | null
      tabs: { id: string; sessionId?: string; isActive?: boolean }[]
    }
  >
}) {
  for (const snapshot of runtime.mobileSessionTabsByWorktree.values()) {
    if (snapshot.tabs.some((tab) => tab.sessionId === CHAT)) {
      return snapshot
    }
  }
  throw new Error('the chat has no tab row')
}

function resultOf<T>(response: RpcResponse): T {
  if (!response.ok) {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call names the method whose result type it reads
  return response.result as T
}

it('gives a closed chat its tab back without starting its agent', async () => {
  const { open, rig: current } = await start()
  expect(current.host.isSessionTabVisible(CHAT)).toBe(false)
  expect(current.host.agentRunning(CHAT)).toBe(false)

  const result = resultOf<AgentOpenResult>(await open(ADDRESS))

  expect(result).toMatchObject({ orcaSessionId: CHAT, sessionId: CHAT, focused: false })
  expect(current.host.isSessionTabVisible(CHAT)).toBe(true)
  expect(current.host.getSessionTabId(CHAT)).not.toBeNull()
  // Opening reveals the record and publishes its tab; it never starts an agent or adds a turn.
  expect(current.host.agentRunning(CHAT)).toBe(false)
  const journal = await readTestHostJournal(current.host, CHAT)
  expect(journal.submissions).toHaveLength(0)
})

it('focuses the reopened tab only when asked', async () => {
  const { open, focused } = await start()

  expect(resultOf<AgentOpenResult>(await open(ADDRESS, true)).focused).toBe(true)

  expect(focused).toEqual([{ worktreeId: expect.any(String), sessionId: CHAT }])
})

it('reports no host focus when no window takes the focus request', async () => {
  const { open, focusHost, rig: current } = await start()
  focusHost.mockReturnValue(false)

  const result = resultOf<AgentOpenResult>(await open(ADDRESS, true))

  expect(result.focused).toBe(false)
  expect(current.host.isSessionTabVisible(CHAT)).toBe(true)
})

it('a paired caller focuses its own live view and never this host window', async () => {
  const { open, focused, runtime, frames } = await start()
  const received = frames('device-1')

  const result = resultOf<AgentOpenResult>(await open(ADDRESS, true, PAIRED_CLI))

  expect(result.focused).toBe(true)
  expect(focused).toEqual([])
  // The caller's own frame carries the follow intent, so its renderer moves to the reopened chat.
  await eventually(() => {
    const follow = received.find((frame) => frame.navigationIntent === 'follow')
    expect(follow?.activeTabId).toBe(
      chatRow(runtime).tabs.find((tab) => tab.sessionId === CHAT)?.id
    )
  })
})

it('reports no paired focus when no live view takes the follow request', async () => {
  const { open, focused, rig: current } = await start()

  const result = resultOf<AgentOpenResult>(await open(ADDRESS, true, PAIRED_CLI))

  expect(result.focused).toBe(false)
  expect(focused).toEqual([])
  expect(current.host.isSessionTabVisible(CHAT)).toBe(true)
})

it('keeps selection-only paired opens successful without a live subscriber', async () => {
  const { open, runtime } = await start()
  const opened = resultOf<AgentOpenResult>(await open(ADDRESS))

  expect(
    await runtime.selectCreatedMobileSessionTabForClient(
      opened.workspaceId,
      { sessionId: CHAT },
      'device-1'
    )
  ).toBe(true)
})

it('a paired open without --focus never asks the caller to follow', async () => {
  const { open, runtime, frames } = await start()
  const received = frames('device-1')

  const result = resultOf<AgentOpenResult>(await open(ADDRESS, undefined, PAIRED_CLI))

  expect(result.focused).toBe(false)
  await eventually(() => expect(received.length).toBeGreaterThan(0))
  expect(received.some((frame) => frame.navigationIntent === 'follow')).toBe(false)
  expect(chatRow(runtime).tabs.some((tab) => tab.sessionId === CHAT)).toBe(true)
})

it('an open without --focus republishes a row main already holds, without selecting it', async () => {
  const { open, runtime, frames } = await start()
  const received = frames('device-1')
  const opened = resultOf<AgentOpenResult>(await open(ADDRESS))
  const before = { ...chatRow(runtime) }
  const chatTabId = before.tabs.find((tab) => tab.sessionId === CHAT)?.id
  if (!chatTabId) {
    throw new Error('the chat has no tab id')
  }
  // A subscriber that still hides this row must be told to show it again.
  runtime['clientSessionTabSelections'].forgetTabs(opened.workspaceId, [chatTabId])
  received.length = 0

  resultOf<AgentOpenResult>(await open(ADDRESS))

  const after = chatRow(runtime)
  // A client that still hid the row is told again; nothing about the selection moves.
  expect(after.snapshotVersion).toBeGreaterThan(before.snapshotVersion)
  expect(after.activeTabId).toBe(before.activeTabId)
  await eventually(() => {
    const republished = received.find((frame) =>
      frame.tabs.some((tab) => tab.type === 'agent-session' && tab.sessionId === CHAT)
    )
    expect(republished).toBeDefined()
    expect(republished?.navigationIntent).toBeUndefined()
  })
})

it('fails an explicit open when the restore index cannot record its tab', async () => {
  const { open, rig: current } = await start()
  vi.spyOn(current.host, 'setSessionTabVisibility').mockRejectedValueOnce(new Error('disk full'))

  const error = errorOf(await open(ADDRESS))

  expect(error.code).toBe('agent_open_refused')
  expect(error.data).toEqual({ effectsApplied: false })
  expect(current.host.isSessionTabVisible(CHAT)).toBe(false)
})

it('keeps an unknown outcome when publication committed before it failed', async () => {
  const { open, runtime } = await start()
  vi.spyOn(runtime, 'publishStructuredAgentSessionTab').mockImplementation(async (input) => {
    input.workspaceAuthority?.committed()
    throw new Error('the host was torn down mid-publication')
  })

  const error = errorOf(await open(ADDRESS))

  expect(error.code).toBe('operation_unknown')
  expect(error.data).toBeUndefined()
  expect(error.message).not.toContain('Nothing was opened')
})

it('says a refused terminal agent needs a connected PTY to switch back', async () => {
  const { open } = await start()
  vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(true)

  const error = errorOf(await open(`orca_session_id:${TERMINAL_AGENT}`))

  expect(error.code).toBe('agent_terminal_unsupported')
  expect(error.message).toContain('terminal_exited')
})

it('refuses a terminal handle and a terminal agent before publishing anything', async () => {
  const { open, rig: current } = await start()
  vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(true)

  expect(await open('term_abc')).toMatchObject({
    ok: false,
    error: { code: 'agent_terminal_handle', data: { effectsApplied: false } }
  })
  expect(await open(`orca_session_id:${TERMINAL_AGENT}`)).toMatchObject({
    ok: false,
    error: { code: 'agent_terminal_unsupported', data: { effectsApplied: false } }
  })
  expect(current.host.isSessionTabVisible(CHAT)).toBe(false)
})

it('refuses an id no agent on this host has', async () => {
  const { open, rig: current } = await start()

  expect(await open(`orca_session_id:${UNKNOWN}`)).toMatchObject({
    ok: false,
    error: { code: 'agent_unknown', data: { effectsApplied: false } }
  })
  expect(current.host.isSessionTabVisible(CHAT)).toBe(false)
})

it("refuses one of a bot's own chats, which that bot's command opens", async () => {
  const { open, rig: current } = await start({
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'folder:bot-home-1',
      workspaceKind: 'folder'
    },
    bots: [{ folderWorkspaceId: 'bot-home-1' }]
  })

  expect(await open(ADDRESS)).toMatchObject({
    ok: false,
    error: { code: 'agent_bot_chat', data: { effectsApplied: false } }
  })
  expect(current.host.isSessionTabVisible(CHAT)).toBe(false)
})
