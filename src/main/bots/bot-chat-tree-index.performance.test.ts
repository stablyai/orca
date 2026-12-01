import { expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotDispatchPlacement } from './bot-chat-dispatches'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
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
    const changed = vi.fn()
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
      changed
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
      changed.mockClear()

      index.workerProgressChanged(dispatch.id)
      index.workerProgressChanged('outside-bots')
      await Promise.resolve()
      expect(changed.mock.calls).toEqual([[{ botIds: [owner.id], kinds: ['workers'] }]])
      expect(checks).toHaveBeenCalledTimes(0)
      expect(listBots).toHaveBeenCalledTimes(0)

      bots.pop()
      index.base(bots[0]!)
      changed.mockClear()
      bots.push(makeTestBot({ id: 'unread-bot' }))
      index.botCatalogChanged()
      index.workerProgressChanged(dispatch.id)
      await Promise.resolve()
      expect(changed).not.toHaveBeenCalled()

      listBots.mockClear()
      checks.mockClear()
      for (let i = 0; i < count; i += 1) {
        index.workerProgressChanged(dispatch.id)
        await Promise.resolve()
      }
      expect(changed).not.toHaveBeenCalled()
      expect(checks).not.toHaveBeenCalled()
      expect(listBots).not.toHaveBeenCalled()
    } finally {
      checks.mockRestore()
      index.dispose()
      db.close()
    }
  }
)
