import {
  acceptedAgentStatuses,
  type AcceptedAgentStatuses
} from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { workerMailFixture } from '../../../../../../shared/agent-session/orchestration-mail.test-fixture'
import type { OrchestrationSessionWorker } from '../../../../../../shared/orchestration-session-workers'
import { NativeChatWorkersContext } from '../../native-chat-workers-context'
import { NativeChatAgentMessageCard } from './NativeChatAgentMessageCard'

const NO_WORKERS: readonly OrchestrationSessionWorker[] = []
const workspace = 'unlisted-worker-fixture'
const leaf = '11111111-1111-4111-8111-111111111111'
const session = (digit: string) => `orca_session_id:${digit.repeat(8)}-1111-4111-8111-111111111111`
const rows = [
  { id: 'chat-working', address: session('1'), relation: 'worker', state: 'working' },
  { id: 'chat-done', address: session('2'), relation: 'worker', state: 'done' },
  { id: 'chat-blocked', address: session('3'), relation: 'worker', state: 'blocked' },
  { id: 'dispatch-working', address: 'dispatch:w', relation: 'worker', state: 'working' },
  { id: 'dispatch-done', address: 'dispatch:d', relation: 'worker', state: 'done' },
  { id: 'coordinator-working', address: session('4'), relation: 'coordinator', state: 'working' }
] as const

let agentStatusByPaneKey: AcceptedAgentStatuses = acceptedAgentStatuses(Object.entries({}))
for (const { id, state } of rows) {
  const paneKey = `${id}:${leaf}`
  agentStatusByPaneKey = agentStatusByPaneKey.replace([
    [
      paneKey,
      {
        paneKey,
        worktreeId: workspace,
        terminalHandle: `term_${id}`,
        agentType: 'codex',
        state,
        prompt: id,
        updatedAt: 1_800_000_000_000,
        stateStartedAt: 1_800_000_000_000,
        stateHistory: []
      }
    ]
  ])
}

/** Mail whose worker is missing from the roster: each sender's single row, then its folded row. */
export const singleAndFolded = defineFixture({
  width: 560,
  store: {
    activeWorktreeId: workspace,
    activeWorkspaceExecutionHostId: 'local',
    tabsByWorktree: {
      [workspace]: rows.map(({ id }) => makeTab({ id, worktreeId: workspace }))
    },
    agentStatusByPaneKey,
    agentSenderPublicationsByHost: {
      local: {
        [workspace]: {
          associations: rows.map(({ id, address }) => ({
            identity: address,
            paneKey: `${id}:${leaf}`,
            worktreeId: workspace,
            dispatchActor: true
          })),
          principals: [],
          attachments: [],
          revision: { epoch: 'fixture', revision: 1 }
        }
      }
    }
  },
  render: () => (
    <NativeChatWorkersContext.Provider value={NO_WORKERS}>
      <div className="space-y-1 bg-chat-pane p-4">
        {rows.flatMap(({ id, address, relation }) =>
          ([1, 2] as const).map((count) => {
            const mail = workerMailFixture(count, address)
            const from = {
              ...mail.from,
              senders: mail.from.senders.map((sender) => ({ ...sender, name: id, relation }))
            }
            return (
              <NativeChatAgentMessageCard
                key={`${id}-${count}`}
                message={{ ...mail, id: `${id}-${count}`, from }}
                from={from}
                runtimeContext={{
                  worktreeId: workspace,
                  worktreePath: null,
                  target: { kind: 'local' }
                }}
                onRefolded={() => {}}
              />
            )
          })
        )}
      </div>
    </NativeChatWorkersContext.Provider>
  )
})
