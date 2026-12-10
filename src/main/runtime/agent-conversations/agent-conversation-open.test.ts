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
import { availableRevealWorkspace } from '../session-tabs/chat/structured-workspace-authority.test-fixture'
import type { RpcResponse } from '../rpc/core'
import { RpcDispatcher } from '../rpc/dispatcher'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'

const CHAT = testOrcaSessionId('6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f')
const ADDRESS = `orca_session_id:${CHAT}`
const TERMINAL_AGENT = testOrcaSessionId('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')
const UNKNOWN = testOrcaSessionId('1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e')
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined

afterEach(async () => {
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
  vi.spyOn(state.runtime, 'focusLaunchedChatInHostWindow').mockImplementation(
    (worktreeId, sessionId) => {
      focused.push({ worktreeId, sessionId })
    }
  )
  vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(false)
  vi.spyOn(agentHookServer, 'terminalAgentIdsOfProviderSession').mockResolvedValue([])
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  let rpc = 0
  const open = (id: string, focus?: true): Promise<RpcResponse> =>
    dispatcher.dispatch({
      id: `rpc-${++rpc}`,
      authToken: 'test-token',
      method: 'agent.open',
      params: { id, ...(focus ? { focus: true } : {}) }
    })
  return { ...state, rig: current, open, focused }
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
