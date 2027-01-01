import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import { threadKey, type ThreadRecord } from '#shared/threads/thread-record'
import { installChats } from '../../ai-vault/structured-sessions/structured-session-ownership.test-support'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ThreadsDeps } from './threads-contract'
import { ThreadsPart } from './threads-part'

const chat = agentSessionRecordFixture()
const thread = {
  workspace: chat.location.workspaceId,
  agent: 'claude',
  provider: 'provider-session-alpha-1',
  pane: 'tab-1:11111111-1111-4111-8111-111111111111'
}
const last = { title: 'Fix it', at: 2_000, turn: 1_500 }
const done: ThreadRecord = { ...thread, last, choice: { state: 'done', at: 3_000, turn: 1_500 } }

function threadsWith(
  saved: ThreadRecord | readonly ThreadRecord[] | undefined,
  rows: AgentStatusIpcPayload[]
) {
  const records = [saved ?? []].flat()
  let ui: Partial<PersistedUIState> = {
    threadRecords: Object.fromEntries(records.map((record) => [threadKey(record), record]))
  }
  const store = {
    getActivityMarkRecords: () => ui,
    updateUI: (updates: Partial<PersistedUIState>) => {
      ui = { ...ui, ...updates }
    },
    getWorkspaceSessionHostIds: () => []
  }
  const deps = {
    host: { store, requireStore: () => store },
    agents: { paneAgentStatuses: { list: () => rows }, readPaneAgentIdentity: () => undefined },
    bots: { botOfWorkspace: () => undefined, agentOrchestrationByPaneKey: () => undefined }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a sync reads only these members.
  return new ThreadsPart(deps as unknown as ThreadsDeps)
}

const synced = (threads: ThreadsPart, report?: ThreadRecord[]) => {
  const result = threads.sync({ report })
  return 'threads' in result ? result.threads : []
}

afterEach(() => setStructuredAgentSessionHost(null))

describe('terminal threads whose conversation a chat holds', () => {
  it('keeps what the person chose while a terminal still has the conversation open', () => {
    installChats([chat])
    const open: AgentStatusIpcPayload = {
      paneKey: thread.pane,
      worktreeId: thread.workspace,
      agentType: 'claude',
      providerSession: { key: 'session_id', id: thread.provider },
      connectionId: null,
      state: 'done',
      prompt: 'Fix it',
      receivedAt: 2_000,
      stateStartedAt: 2_000
    }
    expect(synced(threadsWith(done, [open]))).toEqual([done])
    const retired = synced(threadsWith(done, [])).find((record) => !record.chat)
    expect(retired?.choice?.state).toBe('deleted')
  })

  it('answers a desktop that reports such a thread with its delete', () => {
    installChats([chat])
    const answers = synced(threadsWith(undefined, []), [{ ...thread, last }])
    const answer = answers.find((record) => !record.chat)
    expect(answer?.choice?.state).toBe('deleted')
    expect(answer?.last).toBeUndefined()
    // The same conversation id in another workspace is not that chat's.
    const elsewhere = { ...thread, workspace: 'workspace-2', last }
    expect(synced(threadsWith(undefined, []), [elsewhere])[0]?.last).toEqual(last)
  })

  it('deletes such a thread again when a desktop reports a turn from after its delete', () => {
    installChats([chat])
    const retired: ThreadRecord = { ...thread, choice: { state: 'deleted', at: 1_000 } }
    const answer = synced(threadsWith(retired, []), [{ ...thread, last }])
    const terminal = answer.find((record) => !record.chat)
    expect(terminal?.last).toBeUndefined()
    // Only a delete that covers the turn counts for that desktop.
    expect(terminal?.choice?.state).toBe('deleted')
    expect(terminal?.choice?.at).toBeGreaterThan(last.turn)
  })

  it('keeps a chat that has no turn of its own yet listed as its terminal last looked', () => {
    installChats([chat])
    const own = {
      workspace: thread.workspace,
      agent: chat.provider,
      chat: chat.sessionId,
      pane: chatPaneKey(chat.sessionId)
    }
    const find = (threads: ThreadRecord[], isChat: boolean) =>
      threads.find((record) => !!record.chat === isChat)
    const answer = synced(threadsWith(done, []))
    expect(find(answer, false)?.choice?.state).toBe('deleted')
    expect(find(answer, true)).toEqual({ ...own, last })

    const deleted: ThreadRecord = { ...own, choice: { state: 'deleted', at: 4_000 } }
    const kept = synced(threadsWith([done, deleted], []))
    expect(find(kept, false)?.choice?.state).toBe('deleted')
    expect(find(kept, true)).toEqual(deleted)
  })
})
