import { botBudgetRemoteSourceId } from '../../shared/bots/bot-budget-remote-source'
import { reconcileRefusedRemoteStartBudget } from './orchestration/federation/remote-owned/remote-start-budget-settlement'
import { reconcileUnstartedFederatedBudget } from './orchestration/legacy-remote-home/federated-start-failure'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from './orca-runtime'
import { botOwnerOf } from '../bots/workspaces/bot-workspace-place'
import { botOfHomeWorkspace } from '../../shared/bots/workspaces/bot-homes'
import {
  botBudgetRemoteWorkIncarnation,
  botBudgetRemoteAttemptCurrent,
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
      } else {
        await reconcileRefusedRemoteStartBudget(runtime, db, botId, source)
        if (!botBudgetRemoteWorkEnded(db, source)) {
          continue
        }
        await store.botBudgets.endUnavailable({
          sourceId: source,
          now: Date.now(),
          throughIncarnation: Number(botBudgetRemoteWorkIncarnation(db, source))
        })
      }
    }
    for (const dispatchId of dispatchIds) {
      const known = sources.has(`dispatch:${dispatchId}`)
      const owners = known
        ? [botId]
        : await botBudgetLaunchOwners(runtime, { dispatchIds: [dispatchId] }, ownerReads)
      if (owners.includes(botId)) {
        if (await reconcileUnstartedFederatedBudget(runtime, db, botId, dispatchId)) {
          continue
        }
        await refreshBotBudgetDispatchCoverage(runtime, dispatchId, [botId])
      }
    }
    const remoteObservedAt = Date.now()
    for (const work of activeBotBudgetRemoteWork(db)) {
      const sourceId = botBudgetRemoteSourceId(work)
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
      if (
        owners.includes(botId) &&
        !botBudgetRemoteWorkEnded(db, sourceId) &&
        botBudgetRemoteAttemptCurrent(db, work.taskId, work.requestKey, work.conversationId)
      ) {
        await store.botBudgets.markUnavailable({
          botId,
          sourceId,
          active: true,
          now: remoteObservedAt,
          incarnation: String(work.sendAttempt)
        })
      }
    }
  }
  const metadata = runtime.requireStore()
  const workspaces = new Set([
    ...Object.keys(metadata.getAllWorktreeMeta()),
    ...Object.keys(metadata.getAllWorkspaceLineage?.() ?? {}),
    ...(metadata.getFolderWorkspaces?.() ?? []).map((folder) => folderWorkspaceKey(folder.id))
  ])
  for (const workspaceId of workspaces) {
    const owner = botOwnerOf(metadata, { workspaceId }, { includeDisabledBots: true })
    const home = botOfHomeWorkspace(runtime.bots.list(), workspaceId)
    if (home?.id !== botId && !(owner?.kind === 'bot' && owner.botId === botId)) {
      continue
    }
    const observedAt = Date.now()
    const { terminals } = await runtime.parts.queries.listTerminals(
      `id:${workspaceId}`,
      Number.MAX_SAFE_INTEGER,
      {
        takes: () => true
      }
    )
    for (const terminal of terminals) {
      if (!terminal.ptyId || terminal.verdict === 'exited') {
        continue
      }
      const sourceId = runtime.parts.budgetCoverage.activeSource(
        terminal.ptyId,
        terminal.incarnationId,
        terminal
      )
      if (!sourceId) {
        continue
      }
      await recordBotBudgetUnsupportedWork(runtime, [botId], sourceId, true, observedAt)
    }
  }
}
