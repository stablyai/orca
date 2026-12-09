import type { OrcaRuntimeService } from './orca-runtime'
import { botOwnerOf } from '../bots/bot-workspace-place'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import {
  activeBotBudgetDispatchIds,
  activeBotBudgetRemoteWork,
  botBudgetRemoteWorkEnded
} from './bot-budget-active-work'
import {
  botBudgetLaunchOwners,
  recordBotBudgetUnsupportedWork,
  refreshBotBudgetDispatchCoverage
} from './bot-budget-launch-admission'

export async function reconcileBotBudgetUnsupportedWork(
  runtime: OrcaRuntimeService,
  botId: string
): Promise<void> {
  const store = await runtime.openAgentSessionRecordStore()
  const sources = new Set(await store.botBudgets.activeSources(botId))
  const ownerReads = new Map<string, Promise<string[]>>()
  const db = runtime.getExistingOrchestrationDbForReceipts()
  if (db) {
    const dispatchIds = new Set(activeBotBudgetDispatchIds(db))
    for (const source of sources) {
      if (source.startsWith('dispatch:')) {
        dispatchIds.add(source.slice('dispatch:'.length))
      } else if (botBudgetRemoteWorkEnded(db, source)) {
        await store.botBudgets.endUnavailable({ sourceId: source, now: Date.now() })
      }
    }
    for (const dispatchId of dispatchIds) {
      const known = sources.has(`dispatch:${dispatchId}`)
      const owners = known
        ? [botId]
        : await botBudgetLaunchOwners(runtime, { dispatchIds: [dispatchId] }, ownerReads)
      if (owners.includes(botId)) {
        await refreshBotBudgetDispatchCoverage(runtime, dispatchId, [botId])
      }
    }
    for (const work of activeBotBudgetRemoteWork(db)) {
      const sourceId = `remote-task:${work.taskId}:${work.requestKey}`
      if (sources.has(sourceId)) {
        continue
      }
      const owners = await botBudgetLaunchOwners(
        runtime,
        {
          sessionIds: work.creatorSessionId ? [work.creatorSessionId] : [],
          caller: {
            orcaSessionId: null,
            terminalHandle: work.creatorHandle,
            paneKey: work.creatorPaneKey
          }
        },
        ownerReads
      )
      if (owners.includes(botId)) {
        await recordBotBudgetUnsupportedWork(runtime, [botId], sourceId, true)
      }
    }
  }
  const { terminals } = await runtime.listTerminals(undefined, Number.MAX_SAFE_INTEGER, {
    takes: () => true
  })
  for (const terminal of terminals) {
    const owner = botOwnerOf(
      runtime.requireStore(),
      { workspaceId: terminal.worktreeId, executionHostId: terminal.executionHostId },
      { includeDisabledBots: true }
    )
    const home = botOfHomeWorkspace(runtime.bots.list(), terminal.worktreeId)
    if (home?.id !== botId && !(owner?.kind === 'bot' && owner.botId === botId)) {
      continue
    }
    const sourceId = `terminal-pane:${terminal.tabId}:${terminal.leafId}`
    await (terminal.verdict === 'exited'
      ? store.botBudgets.endUnavailable({ sourceId, now: Date.now() })
      : recordBotBudgetUnsupportedWork(runtime, [botId], sourceId, true))
  }
}
