import { expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { settleFailedWorkerTurn } from '../runtime/orchestration/workers/turn-stops/worker-turn-failure-settlement'
import type { OrchestrationSessionWorker } from '../../shared/orchestration-session-workers'
import { BotDispatchPlacement } from './bot-chat-dispatches'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { BotChatTreeWorkerCache } from './bot-chat-tree-worker-cache'
import { makeTestBot } from './bot.test-fixture'

it.each([10, 100])(
  'finds a progress note owner without visiting any of %i bot placements',
  async (count) => {
    const db = new OrchestrationDb(':memory:')
    const ownerSession = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
    const workerSession = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
    const bots = Array.from({ length: count }, (_, i) => makeTestBot({ id: `bot-${i}` }))
    const owner = bots.at(-1)!
    const listBots = vi.fn(() => bots)
    const reader = {
      getRecord: () => null,
      listRecords: () => [],
      onRecordsChanged: () => () => {}
    }
    const index = createBotChatTreeIndex({
      bots: listBots,
      records: () => reader,
      db: () => db,
      backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
      inputs: (bot) => ({
        bot,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        links:
          bot === owner
            ? [
                {
                  source: 'slack',
                  externalId: 'test',
                  sessionId: ownerSession,
                  agent: 'codex',
                  paneKey: chatPaneKey(ownerSession),
                  createdAt: 0
                }
              ]
            : [],
        automationById: new Map(),
        runs: []
      }),
      changed: () => {}
    })
    const checks = vi.spyOn(BotDispatchPlacement.prototype, 'has')
    try {
      bots.forEach((bot) => index.base(bot))
      db.workerStatusListener = (id, change) => index.dispatchLinkChanged(id, change)
      const dispatch = db.createDispatchContext({
        taskId: db.createTask({ runId: 'run_legacy_local', spec: 'Work' }).id,
        creator: { kind: 'session', orcaSessionId: ownerSession },
        assigneeHandle: formatOrcaSessionAddress(workerSession),
        maxDepth: 10
      })
      // The production writer adds it to an already-built placement after the transaction.
      await Promise.resolve()
      listBots.mockClear()
      checks.mockClear()

      expect([...index.knownDispatchOwners(dispatch.id)!]).toEqual([owner.id])
      expect(index.knownDispatchOwners('missing')?.size).toBe(0)
      expect(checks).toHaveBeenCalledTimes(0)
      expect(listBots).toHaveBeenCalledTimes(0)

      bots.pop()
      index.base(bots[0]!)
      expect(index.knownDispatchOwners(dispatch.id)?.size).toBe(0)
      index.botCatalogChanged()
      expect(index.knownDispatchOwners(dispatch.id)).toBeUndefined()
    } finally {
      checks.mockRestore()
      index.dispose()
      db.close()
    }
  }
)

it.each([10, 100, 1_000])(
  'settles with constant invalidation after %i historical failures',
  async (count) => {
    const db = new OrchestrationDb(':memory:')
    const session = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
    const bots = Array.from({ length: 10 }, (_, i) => makeTestBot({ id: `bot-${i}` }))
    const index = createBotChatTreeIndex({
      bots: () => bots,
      records: () => null,
      db: () => db,
      backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
      inputs: (bot) => ({
        bot,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        links:
          bot === bots[0]
            ? [
                {
                  source: 'slack',
                  externalId: 'test',
                  sessionId: session,
                  agent: 'codex',
                  paneKey: chatPaneKey(session),
                  createdAt: 0
                }
              ]
            : [],
        automationById: new Map(),
        runs: []
      }),
      changed: () => {}
    })
    try {
      const run = db.createRun({
        objective: 'Review',
        coordinatorHandle: 'coord',
        coordinatorPaneKey: null
      })
      const task = db.createTask({ runId: run.id, spec: 'Check the diff' })
      db.db
        .prepare(`
      WITH RECURSIVE history(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM history WHERE i < ?)
      INSERT INTO dispatch_contexts(id, task_id, run_id, creator_orca_session_id, status, last_failure)
      SELECT 'prior_' || i, ?, ?, ?, 'failed', 'Previous attempt' FROM history
    `)
        .run(count, task.id, run.id, session)
      db.db
        .prepare(`
      INSERT INTO remote_dispatches(dispatch_id, conversation_id, run_id, environment_id,
         task_id, status, task_settled_here)
      SELECT 'remote_' || id, 'peer_run', run_id, 'peer', task_id, 'dispatched', 2
      FROM dispatch_contexts WHERE task_id = ?
      `)
        .run(task.id)
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_worker',
        creator: { kind: 'session', orcaSessionId: session },
        maxDepth: 10
      })
      const cache = new BotChatTreeWorkerCache()
      for (const [i, bot] of bots.entries()) {
        index.base(bot)
        const id = `prior_${i + 1}`
        const worker: OrchestrationSessionWorker = {
          dispatchId: id,
          taskId: task.id,
          runId: run.id,
          state: 'failed',
          liveness: 'exited',
          title: 'Check the diff',
          agent: null,
          host: 'local',
          worktreeId: null,
          paneKey: null,
          chatSessionId: null,
          startedAt: 1,
          settledAt: 2
        }
        await cache.read(
          {
            botId: bot.id,
            source: db,
            dispatchIds: [id],
            settled: new Set([id]),
            evidenceOf: () => ''
          },
          async () => [worker]
        )
      }
      const notices: (string | null)[] = []
      db.workerStatusListener = (id, change) => {
        notices.push(id)
        cache.rowChanged(id, change)
        index.dispatchLinkChanged(id, change)
      }
      let deletions = 0
      const deleteEntry = Map.prototype.delete
      const deletes = vi.spyOn(Map.prototype, 'delete').mockImplementation(function (
        this: Map<unknown, unknown>,
        key: unknown
      ) {
        if (key === dispatch.id || (typeof key === 'string' && key.startsWith('prior_'))) {
          deletions += 1
        }
        return deleteEntry.call(this, key)
      })
      const apply = vi.spyOn(BotDispatchPlacement.prototype, 'apply')
      let settled
      try {
        settled = settleFailedWorkerTurn(
          db,
          { kind: 'local', dispatch },
          {
            from: 'term_worker',
            turnKey: 'turn-1',
            requestError: {
              kind: 'providerResponseFailed',
              text: 'Provider disconnected',
              facts: {}
            }
          },
          { notify: () => {} }
        )
      } finally {
        deletes.mockRestore()
      }
      await Promise.resolve()
      expect(settled).toBe('settled')
      expect(notices).toEqual([dispatch.id])
      expect(deletions).toBe(1)
      expect(apply.mock.calls.map(([, link]) => link.id)).toEqual([dispatch.id])
      apply.mockRestore()
      expect(
        index
          .base(bots[0]!)
          .placement.dispatches()
          .find(({ id }) => id === dispatch.id)?.failed
      ).toBe(true)
    } finally {
      vi.restoreAllMocks()
      index.dispose()
      db.close()
    }
  }
)
