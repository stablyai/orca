import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { collectRuntimeWorktreePtyAgentSources } from '../workspaces/process-listing/runtime-worktree-pty-agent-sources'
import { agentConversationPlaces } from './agent-conversation-list'

const SESSION = '11111111-1111-4111-8111-111111111111'
const record = agentSessionConversationView(
  agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION }))
)
const subject = { kind: 'structured-session' as const, sessionId: SESSION, ...record.location }

afterEach(() => agentHookServer.dropStructuredStatus(subject))

/** The model each command names, and the one the desktop's row shows, for one host summary. */
async function models(fields: Pick<AgentSessionStatusSummary, 'model' | 'reportedModel'>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ingest and both projections read only these summary fields
  const summary = {
    sessionId: SESSION,
    workspaceId: record.location.workspaceId,
    agent: 'codex',
    status: 'idle',
    latestPrompt: 'hi',
    updatedAt: 5,
    ...fields
  } as AgentSessionStatusSummary
  agentHookServer.ingestStructuredStatus(summary, subject)
  const read = () => summary
  const [listed] = collectRuntimeWorktreePtyAgentSources({
    hookSnapshots: agentHookServer.getPublicStatusSnapshotForPane(chatPaneKey(SESSION)),
    readStructuredSummary: read,
    mirroredWorktreeIdByTabId: new Map(),
    connectedPtyEvidence: {
      tabIds: new Set(),
      paneKeys: new Set(),
      ptyIdByTerminalHandle: new Map(),
      terminalHandleByPaneKey: new Map()
    },
    chatOrcaSessionId: (id) => id,
    screenMayHoldDialog: () => false
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat place reads only orchestration and names from the runtime
  const runtime = {
    parts: {
      records: {},
      agents: { getAgentStatusOrchestrationContextForPaneKey: () => undefined },
      mail: { orchestrationSenderNames: { agentRowNamer: () => () => null } }
    }
  } as unknown as Parameters<typeof agentConversationPlaces>[0]
  const [shown] = await agentConversationPlaces(
    runtime,
    { getWorkspaceLabel: () => null },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolved chat's store is read by session id alone
    {
      kind: 'chat',
      orcaSessionId: SESSION,
      record,
      store: { getRecord: () => record }
    } as never,
    read
  )
  return {
    list: listed!.model,
    show: shown!.model,
    desktop: agentHookServer.getPublicStatusSnapshotForPane(chatPaneKey(SESSION))[0]?.model
  }
}

describe('the model agent list and agent show name for a chat', () => {
  it('leaves out a pick the agent never reported, which the desktop still shows', async () => {
    expect(await models({ model: 'saved', reportedModel: null })).toEqual({
      list: undefined,
      show: undefined,
      desktop: 'saved'
    })
  })

  it('names the reported model over a different saved pick', async () => {
    expect(await models({ model: 'saved', reportedModel: 'running' })).toEqual({
      list: 'running',
      show: 'running',
      desktop: 'running'
    })
  })
})
