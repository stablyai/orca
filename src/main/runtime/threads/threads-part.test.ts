import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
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

function threadsWith(record: ThreadRecord | undefined, rows: AgentStatusIpcPayload[]) {
  let ui: Partial<PersistedUIState> = record
    ? { threadRecords: { [threadKey(record)]: record } }
    : {}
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
    bots: { botOfWorkspace: () => undefined }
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
    expect(synced(threadsWith(done, []))[0]?.choice?.state).toBe('deleted')
  })

  it('answers a desktop that reports such a thread with its delete', () => {
    installChats([chat])
    const [answer] = synced(threadsWith(undefined, []), [{ ...thread, last }])
    expect(answer?.choice?.state).toBe('deleted')
    expect(answer?.last).toBeUndefined()
    // The same conversation id in another workspace is not that chat's.
    const elsewhere = { ...thread, workspace: 'workspace-2', last }
    expect(synced(threadsWith(undefined, []), [elsewhere])[0]?.last).toEqual(last)
  })
})
