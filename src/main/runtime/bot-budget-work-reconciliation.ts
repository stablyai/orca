import { botBudgetRemoteSourceId } from '#shared/bots/bot-budget-remote-source'
import { reconcileUnstartedFederatedBudget } from './orchestration/legacy-remote-home/federated-start-failure'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from './orca-runtime'
import { botOwnerOf } from '../bots/workspaces/bot-workspace-place'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { settleBotBudgetRemoteAttempt } from './bot-budget-active-work'
import { orchestrationReader } from './orchestration/db/reader-worker/orchestration-reader-client'
import type { OrchestrationDb } from './orchestration/db/orchestration-db'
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
  const db = runtime.parts.orchestration.getExistingOrchestrationDbForReceipts()
  if (db) {
    const work = await orchestrationReader().read(db, 'botBudgetWork', { sourceIds: [...sources] })
    for (const attempt of work.remoteAttempts) {
      await settleBotBudgetRemoteAttempt(runtime, botId, attempt)
    }
    const dispatchIds = new Set(work.dispatchIds)
    for (const source of sources) {
      if (source.startsWith('dispatch:')) {
        dispatchIds.add(source.slice('dispatch:'.length))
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
    await recordActiveRemoteWork(runtime, db, botId, sources, ownerReads)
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

async function recordActiveRemoteWork(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  botId: string,
  knownSources: ReadonlySet<string>,
  ownerReads: Map<string, Promise<string[]>>
): Promise<void> {
  const observedAt = Date.now()
  const owned = new Set<string>()
  for (const work of await orchestrationReader().read(db, 'botBudgetRemoteWork', {})) {
    const sourceId = botBudgetRemoteSourceId(work)
    if (knownSources.has(sourceId)) {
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
      owned.add(sourceId)
    }
  }
  if (owned.size === 0) {
    return
  }
  const { botBudgets } = await runtime.openAgentSessionRecordStore()
  // Read again: a start may have ended, or been sent again, while its owner was looked up.
  for (const work of await orchestrationReader().read(db, 'botBudgetRemoteWork', {})) {
    const sourceId = botBudgetRemoteSourceId(work)
    if (owned.has(sourceId)) {
      await botBudgets.markUnavailable({
        botId,
        sourceId,
        active: true,
        now: observedAt,
        incarnation: String(work.sendAttempt)
      })
    }
  }
}
