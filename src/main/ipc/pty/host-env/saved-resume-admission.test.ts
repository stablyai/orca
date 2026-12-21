import { expect, it } from 'vitest'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { encodeAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { loadAgentSessionStoreRecordRow } from '../../../runtime/agent-session/records/agent-session-record-rows'
import {
  listAgentSessionConversations,
  type AgentSessionStoreState
} from '../../../runtime/agent-session/records/agent-session-store-state'
import {
  AgentSessionTabTable,
  agentSessionVisibleTabIndex
} from '../../../runtime/agent-session/records/agent-session-tab-table'
import { admitColdRestoreReattach, admitResumeSpawn } from './saved-resume-admission'

const providerSession = { key: 'session_id', id: '019fd532-7c11-7a90-b6de-4e1a2c3d5f60' } as const
const adopted = agentSessionRecordFixture({
  sessionId: 'chat-adopted',
  providerHandleChain: [
    {
      linkId: 'link-1',
      origin: 'adopted',
      mintedAtFence: 1,
      observedAt: 0,
      handle: claudeProviderHandle(providerSession.id, null)
    }
  ]
})

function restore(
  lease: Record<string, unknown> = {},
  sessionTabs: AgentSessionTabTable | null = new AgentSessionTabTable()
) {
  const state: AgentSessionStoreState = {
    records: new Map(),
    unreadableRecords: new Map(),
    operations: new Map(),
    retiredClaimKeys: [],
    sessionTabs
  }
  const row = encodeAgentSessionRecord(adopted)
  loadAgentSessionStoreRecordRow(
    state,
    adopted.sessionId,
    JSON.stringify({ ...row, lease: { ...row.lease, ...lease } }),
    false
  )
  const runtime = {
    getAgentProviderSessionRows: () => [],
    openAgentSessionRecordStore: async () => ({
      listConversations: () => listAgentSessionConversations(state),
      getVisibleSessionTabIndex: () => agentSessionVisibleTabIndex(state)
    })
  }
  return {
    runtime,
    spawn: () =>
      admitResumeSpawn(
        runtime,
        { launchAgent: 'claude', resumeOrigin: 'saved', resumeProviderSession: providerSession },
        null
      )
  }
}

it('restores a saved terminal after closing an adopted chat that never acquired its lease', async () => {
  const { runtime, spawn } = restore()
  const reattach = await admitColdRestoreReattach(
    runtime,
    { coldRestore: true },
    {
      paneKey: 'pane',
      saved: {
        paneKey: 'pane',
        worktreeId: 'worktree',
        agent: 'claude',
        providerSession,
        prompt: '',
        state: 'waiting',
        capturedAt: 1,
        updatedAt: 1
      }
    },
    null
  )
  expect([(await spawn())?.verdict, reattach?.verdict]).toEqual(['admitted', 'admitted'])
})

it('requires proof that the adopted chat tab is closed', async () => {
  const visible = new AgentSessionTabTable([['tab', adopted.sessionId]])
  expect((await restore({}, visible).spawn())?.verdict).toBe('chat-home')
  expect((await restore({}, null).spawn())?.verdict).toBe('unverifiable')
})

it.each([
  { runtimeFence: 2 },
  { minimumNextFence: 2 },
  { unreconciled: true },
  { minimumNextFence: 'unreadable' }
])('refuses an unproven writer even with the tab closed: %o', async (lease) => {
  expect((await restore(lease).spawn())?.verdict).toBe('chat-writing')
})
