import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { sendGroupMessage } from './send-group'

it('inserts no group mail when a coordinator is replaced during budget admission', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.runs.createRun({
      objective: 'group authority',
      coordinatorHandle: 'coordinator',
      coordinatorPaneKey: 'coordinator:leaf'
    })
    let replaced = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only terminal discovery, routing, and no-bot admission run before the authority refusal.
    const runtime = {
      parts: {
        mail: { hasMessageWaiterFor: () => false, readTerminalMailHold: () => null },
        queries: {
          listTerminals: async () => ({
            terminals: [{ handle: 'recipient', worktreeId: 'workspace' }]
          })
        }
      },
      getLiveTerminalPaneKey: (handle: string) => `${handle}:leaf`,
      bots: {
        list: () => {
          if (!replaced) {
            replaced = true
            db.runBindings.bindRun({
              runId: run.id,
              coordinatorHandle: 'replacement',
              coordinatorPaneKey: 'replacement:leaf'
            })
          }
          return []
        }
      }
    } as unknown as OrcaRuntimeService
    await expect(
      sendGroupMessage({
        params: { to: '@worktree:workspace', body: 'work', type: 'status', subject: 'work' },
        runtime,
        db,
        from: 'coordinator',
        groupAddress: '@worktree:workspace',
        sender: {
          address: 'coordinator',
          terminalHandle: 'coordinator',
          paneKey: 'coordinator:leaf',
          orcaSessionId: null
        },
        senderPaneKey: 'coordinator:leaf',
        senderRunId: run.id,
        explicitRunId: undefined,
        legacyCoordinatorRunId: run.id,
        revalidateLegacyCoordinator: () => {
          const current = db.runs.getRun(run.id)!
          if (current.consumer_generation !== run.consumer_generation) {
            throw new OrchestrationError('consumer_fenced', 'The coordinator was replaced.')
          }
          return current.id
        },
        recordMutationReceipt: undefined,
        withSendWarnings: (receipt) => receipt
      })
    ).rejects.toMatchObject({ code: 'consumer_fenced' })
    expect(replaced).toBe(true)
    expect(db.runs.getRun(run.id)?.coordinator_handle).toBe('replacement')
    expect(db.db.prepare('SELECT COUNT(*) AS count FROM messages').get()).toEqual({ count: 0 })
  } finally {
    db.close()
  }
})
