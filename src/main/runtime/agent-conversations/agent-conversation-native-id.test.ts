import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { RuntimeWorktreePsResult } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { AgentSessionRecordReader } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  chatNativeSessionId,
  createNativeSessionIdReader,
  terminalNativeSessionId
} from './agent-conversation-native-id'
import type { AgentSessionRecordStore } from '../agent-session/records/agent-session-record-store'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { projectAgentConversationList } from './agent-conversation-list'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

const ROOT = '00000000-0000-4000-8000-000000000001'
const AFTER_CLEAR = '00000000-0000-4000-8000-000000000002'
const CHAT_PANE = chatPaneKey(ROOT)

function chatRecord(
  sessionId: string,
  nativeIds: string[],
  replacementSessionId?: string
): AgentSessionConversationView {
  return fake({
    sessionId,
    location: { executionHostId: 'local', wslDistro: null },
    providerHandleChain: nativeIds.map((nativeId) => ({ handle: { agent: 'claude', nativeId } })),
    ...(replacementSessionId
      ? {
          conversationCommand: { command: 'clear', phase: 'committed', replacementSessionId }
        }
      : {})
  })
}

function storeOf(records: AgentSessionConversationView[]): AgentSessionRecordReader {
  return fake({
    getRecord: (id: string) => records.find((record) => record.sessionId === id) ?? null,
    listRecords: () => records
  })
}

describe('chatNativeSessionId', () => {
  it("is the provider's latest handle", () => {
    const store = storeOf([chatRecord(ROOT, ['claude-old', 'claude-now'])])
    expect(chatNativeSessionId(store, ROOT)).toBe('claude-now')
  })

  it('follows a /clear to the session that runs the chat now', () => {
    const store = storeOf([
      chatRecord(ROOT, ['claude-before-clear'], AFTER_CLEAR),
      chatRecord(AFTER_CLEAR, ['claude-after-clear'])
    ])
    expect(chatNativeSessionId(store, ROOT)).toBe('claude-after-clear')
  })

  it('is null before the provider answers or when no record backs the chat', () => {
    expect(chatNativeSessionId(storeOf([chatRecord(ROOT, [])]), ROOT)).toBeNull()
    expect(chatNativeSessionId(storeOf([]), ROOT)).toBeNull()
    expect(chatNativeSessionId(null, ROOT)).toBeNull()
  })
})

describe('terminalNativeSessionId', () => {
  it("takes the provider session of the agent's own status row", () => {
    const statuses = [
      { orcaSessionId: 'codex_other', providerSession: { id: 'thread-other' } },
      { orcaSessionId: 'codex_mine', providerSession: { id: 'thread-mine' } }
    ]
    expect(terminalNativeSessionId(statuses, 'codex_mine')).toBe('thread-mine')
  })

  it("is null without the agent's Orca session ID, even when an earlier agent's row remains", () => {
    expect(
      terminalNativeSessionId(
        [{ orcaSessionId: 'codex_old', providerSession: { id: 'thread-old' } }],
        null
      )
    ).toBeNull()
  })

  it('is null when no row reports a provider session', () => {
    expect(terminalNativeSessionId([{ orcaSessionId: 'codex_mine' }], 'codex_mine')).toBeNull()
    expect(terminalNativeSessionId([], null)).toBeNull()
  })
})

describe('createNativeSessionIdReader', () => {
  afterEach(() => vi.restoreAllMocks())

  const PANE = 'tab-1:pane-1'
  /** A pane whose hook rows still hold an earlier agent's row before the current agent's. */
  function paneRows(rows: { orcaSessionId: string; id: string }[]) {
    return vi
      .spyOn(agentHookServer, 'getPublicStatusSnapshotForPane')
      .mockReturnValue(
        rows.map(({ orcaSessionId, id }) =>
          fake<AgentStatusIpcPayload>({ paneKey: PANE, orcaSessionId, providerSession: { id } })
        )
      )
  }
  const noStore = {
    openAgentSessionRecordStore: () => Promise.reject(new Error('no store in this test'))
  }

  it("takes a slept terminal row's own provider session, with no hook row in its pane", async () => {
    paneRows([])
    const read = await createNativeSessionIdReader(noStore)
    expect(
      read({
        kind: 'terminal',
        orcaSessionId: null,
        paneKey: PANE,
        providerSessionId: 'thread-slept'
      })
    ).toBe('thread-slept')
  })

  it("falls back to the pane's hook row that names the agent, never an earlier agent's", async () => {
    paneRows([
      { orcaSessionId: 'codex_old', id: 'thread-old' },
      { orcaSessionId: 'codex_mine', id: 'thread-mine' }
    ])
    const read = await createNativeSessionIdReader(noStore)
    expect(read({ kind: 'terminal', orcaSessionId: 'codex_mine', paneKey: PANE })).toBe(
      'thread-mine'
    )
    expect(read({ kind: 'terminal', orcaSessionId: null, paneKey: PANE })).toBeNull()
  })

  it("reads a chat's id from its record store, not from its row or hook rows", async () => {
    const hookRows = paneRows([{ orcaSessionId: ROOT, id: 'claude-hook' }])
    const records = [chatRecord(ROOT, ['claude-old', 'claude-now'])]
    const read = await createNativeSessionIdReader({
      openAgentSessionRecordStore: async () =>
        fake<AgentSessionRecordStore>({
          getConversation: (id: string) => records.find((record) => record.sessionId === id),
          listConversations: () => records,
          getVisibleSessionTabIndex: () => new Map()
        })
    })
    const chat = { kind: 'chat' as const, paneKey: CHAT_PANE, providerSessionId: 'claude-row' }
    expect(read({ ...chat, orcaSessionId: ROOT })).toBe('claude-now')
    expect(read({ ...chat, orcaSessionId: null })).toBeNull()
    expect(hookRows).not.toHaveBeenCalled()
  })
})

describe('projectAgentConversationList', () => {
  const ps = fake<RuntimeWorktreePsResult>({
    truncated: false,
    worktrees: [
      {
        worktreeId: 'wt1',
        displayName: 'feature',
        agents: [
          { paneKey: CHAT_PANE, orcaSessionId: ROOT, agentType: 'claude' },
          { paneKey: 'tab-1:pane-1', orcaSessionId: 'codex_mine', agentType: 'codex' },
          { paneKey: 'tab-2:pane-1', agentType: 'codex', providerSessionId: 'thread-slept' }
        ].map((row) => ({
          ...row,
          state: 'done',
          taskTitle: null,
          displayName: null,
          lastAssistantMessage: null,
          updatedAt: 0
        }))
      }
    ]
  })

  it("gives each row the native id its reader finds, by kind and the row's own provider session", () => {
    const seen: string[] = []
    const result = projectAgentConversationList(ps, {}, (row) => {
      seen.push(`${row.kind}:${row.orcaSessionId}:${row.paneKey}:${row.providerSessionId}`)
      return row.orcaSessionId === ROOT
        ? 'claude-uuid'
        : row.orcaSessionId
          ? 'codex-thread'
          : (row.providerSessionId ?? null)
    })

    expect(result.agents.map((agent) => [agent.kind, agent.nativeSessionId])).toEqual([
      ['chat', 'claude-uuid'],
      ['terminal', 'codex-thread'],
      ['terminal', 'thread-slept']
    ])
    expect(seen).toEqual([
      `chat:${ROOT}:${CHAT_PANE}:undefined`,
      'terminal:codex_mine:tab-1:pane-1:undefined',
      'terminal:null:tab-2:pane-1:thread-slept'
    ])
  })
})
