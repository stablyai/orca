import { mapWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
import type { BotWorkerSummary } from '../../shared/bots/bot-work-list'
import { ownPullRequest } from './bot-work-pr-match'
import { WORKSPACE_READ_CONCURRENCY } from './bot-work-row-read'
import { cleanBotWorkText } from './bot-work-turn-note'
import type { BotWorkCheck, BotWorkRecordDeps } from './bot-work-types'

export function summarizeBotWork(
  deps: Pick<BotWorkRecordDeps, 'conversationTitle'>,
  { row, worker, workspace }: BotWorkCheck
): BotWorkerSummary {
  const linked =
    row.askedInApp && row.address.source !== 'chat' ? null : deps.conversationTitle(row.address)
  return {
    id: row.rowId,
    title: cleanBotWorkText(worker?.title ?? `dispatch:${row.dispatchId}`),
    agent: worker?.agent ?? null,
    state: worker?.state ?? null,
    ...(row.closedAt === null && worker?.idle ? { idle: true } : {}),
    ...(row.closedAt === null && worker?.state === 'working' && worker.progressNote
      ? {
          progressNote: cleanBotWorkText(worker.progressNote),
          progressUpdatedAt: worker.progressUpdatedAt ?? null
        }
      : {}),
    ...(row.closedAt === null ? {} : { closedAt: row.closedAt }),
    dispatchId: worker?.dispatchId ?? row.dispatchId,
    workspace: workspace ? cleanBotWorkText(workspace.name) : null,
    server: worker?.hostName ? cleanBotWorkText(worker.hostName) : null,
    // A reused workspace's current PR cannot establish a closed dispatch's PR.
    pr: row.closedAt === null && workspace ? ownPullRequest(workspace) : null,
    startedAt: worker?.startedAt ?? null,
    source: {
      source: row.askedInApp || row.address.source === 'chat' ? 'app' : row.address.source,
      title: linked ? cleanBotWorkText(linked) : null
    }
  }
}

async function enrichHistory(
  deps: BotWorkRecordDeps,
  rows: BotWorkCheck['row'][]
): Promise<BotWorkCheck[]> {
  if (!rows.length) {
    return []
  }
  const workers = await deps
    .workers(
      rows.map((row) => row.dispatchId),
      'exact'
    )
    .catch(() => null)
  const readWorkspace = deps.workspaces()
  return mapWithConcurrency(rows, WORKSPACE_READ_CONCURRENCY, async (row) => {
    const read = workers?.get(row.dispatchId)
    // Never attribute a later retry's state or PR to an older closed record.
    const worker = read?.dispatchId === row.dispatchId && read.host === row.host ? read : null
    const workspace = worker ? await readWorkspace(worker).catch(() => null) : null
    return { row, worker, workspace: workspace === 'gone' ? null : workspace }
  })
}

export async function readBotWorkHistory(
  deps: BotWorkRecordDeps,
  botId: string,
  live: readonly BotWorkCheck[]
): Promise<BotWorkerSummary[]> {
  const liveSummaries = live.map((check) => summarizeBotWork(deps, check))
  const store = deps.store()
  const enriched = await enrichHistory(deps, await store.recentClosedRows(botId))
  const metadata = new Map(enriched.map((check) => [check.row.rowId, check]))
  // Never hold the DB transaction across worker or workspace reads.
  const { open, closed } = await store.historySnapshot(
    botId,
    live.map((check) => check.row)
  )
  const items = liveSummaries.filter((_, i) => open[i])
  for (const row of closed) {
    const prior = metadata.get(row.rowId)
    // A newly closed dispatch has no verified historical metadata yet.
    const read = prior?.row.generation === row.generation ? prior : null
    const item = summarizeBotWork(deps, {
      row,
      worker: read?.worker ?? null,
      workspace: read?.workspace ?? null
    })
    if (item.state !== 'completed' && item.state !== 'failed' && item.state !== 'stopped') {
      item.state =
        row.closeReason === 'stopped'
          ? 'stopped'
          : row.closeReason === 'start_failed'
            ? 'failed'
            : null
    }
    items.push(item)
  }
  return items
}
