import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { projectStatus } from './structured-agent-session-status-projection'

const SESSION = '11111111-1111-4111-8111-111111111111'

/** The model the row shows after `fields` arrive, on a row that already showed `running`. */
function rowModelAfter(
  fields: Pick<AgentSessionStatusSummary, 'model' | 'reportedModel'>
): string | undefined {
  const project = (summary: Pick<AgentSessionStatusSummary, 'model' | 'reportedModel'>): void =>
    useAppStore.getState().transactAgentStatuses((transaction) =>
      projectStatus(
        transaction,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projection reads only the tab's identity and label
        {
          id: `tab-${SESSION}`,
          entityId: SESSION,
          worktreeId: 'wt',
          label: 'Chat',
          agentSessionAgent: 'codex',
          contentType: 'agent-session'
        } as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the projected summary fields matter
        {
          sessionId: SESSION,
          workspaceId: 'wt',
          agent: 'codex',
          status: 'idle',
          latestPrompt: 'hi',
          updatedAt: 5,
          ...summary
        } as AgentSessionStatusSummary,
        'live',
        null
      )
    )
  project({ reportedModel: 'running' })
  project(fields)
  return useAppStore.getState().agentStatusByPaneKey.get(chatPaneKey(SESSION))?.model
}

it('drops a model from the row when the host withdraws it or an older host omits it', () => {
  expect(rowModelAfter({ reportedModel: null })).toBeUndefined()
  expect(rowModelAfter({ reportedModel: null, model: 'saved' })).toBe('saved')
  expect(rowModelAfter({})).toBeUndefined()
})
