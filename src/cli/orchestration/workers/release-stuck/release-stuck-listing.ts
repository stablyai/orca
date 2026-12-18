import type { RuntimeClient } from '../../../runtime/client'
import { RuntimeClientError } from '../../../runtime/connection/types'
import type { ReleaseStuckInterrupt } from './release-stuck-interrupt'
import {
  addListedRow,
  emptyStuckPlan,
  type StuckListRow,
  type StuckPlan
} from './release-stuck-plan'

const PAGE_LIMIT = 100
const LISTING_ATTEMPTS = 3

type WorkerListReply = { result: WorkerListPage; _meta?: { runtimeId?: string } }

type WorkerListPage = {
  workers: StuckListRow[]
  page?: { hasMore: boolean; nextCursor: string | null }
}

export type ListingOutcome =
  | { kind: 'complete'; plan: StuckPlan; fallback: boolean; runtimeId: string | null }
  | { kind: 'interrupted' }
  | { kind: 'failed'; code: string; message: string }

type ListingClient = Pick<RuntimeClient, 'call'>

class ListingInterrupted extends Error {}

/** Always complete before any release: a partial plan fails closed instead of releasing part of it. */
export async function listStuckWorkers(
  client: ListingClient,
  run: string | undefined,
  interrupt: ReleaseStuckInterrupt
): Promise<ListingOutcome> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await listOnce(client, run, interrupt, true)
    } catch (error) {
      if (error instanceof ListingInterrupted) {
        return { kind: 'interrupted' }
      }
      const code = errorCode(error)
      if (code === 'worker_list_snapshot_too_large') {
        return await listFallback(client, run, interrupt)
      }
      // An evicted snapshot or a deleted row expires the cursor; a fresh listing is safe before any release.
      if (code === 'worker_list_cursor_expired' && attempt < LISTING_ATTEMPTS) {
        continue
      }
      return failed(error)
    }
  }
}

async function listFallback(
  client: ListingClient,
  run: string | undefined,
  interrupt: ReleaseStuckInterrupt
): Promise<ListingOutcome> {
  try {
    return await listOnce(client, run, interrupt, false)
  } catch (error) {
    return error instanceof ListingInterrupted ? { kind: 'interrupted' } : failed(error)
  }
}

/** `filtered` pins a snapshot of stuck rows; the fallback reads every row behind a watermark and filters here. */
async function listOnce(
  client: ListingClient,
  run: string | undefined,
  interrupt: ReleaseStuckInterrupt,
  filtered: boolean
): Promise<ListingOutcome> {
  const plan = emptyStuckPlan()
  let cursor: string | undefined
  let runtimeId: string | null = null
  for (;;) {
    const raced = await interrupt.race(
      client.call<WorkerListPage>('orchestration.workerList', {
        paginate: true,
        ...(filtered ? { terminalState: 'release_unknown' } : {}),
        ...(run ? { run } : {}),
        limit: PAGE_LIMIT,
        ...(cursor ? { cursor } : {})
      }),
      0
    )
    if (!raced.done) {
      throw new ListingInterrupted()
    }
    if ('error' in raced) {
      throw raced.error
    }
    const reply: WorkerListReply = raced.value
    // Every page must come from the same Orca start, or the plan mixes two inventories.
    const repliedId = reply._meta?.runtimeId ?? null
    if (runtimeId !== null && repliedId !== runtimeId) {
      throw new RuntimeClientError(
        'worker_list_cursor_expired',
        'The Orca runtime restarted while listing.'
      )
    }
    runtimeId = repliedId
    const page = reply.result
    if (!page.page) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The connected Orca runtime does not page worker-list, so no stuck workers were released. Update Orca and retry.'
      )
    }
    for (const row of page.workers) {
      addListedRow(plan, row, filtered)
    }
    if (!page.page.hasMore || !page.page.nextCursor) {
      return { kind: 'complete', plan, fallback: !filtered, runtimeId }
    }
    cursor = page.page.nextCursor
  }
}

function errorCode(error: unknown): string {
  return error instanceof RuntimeClientError ? error.code : 'unexpected_error'
}

function failed(error: unknown): ListingOutcome {
  return {
    kind: 'failed',
    code: errorCode(error),
    message: error instanceof Error ? error.message : String(error)
  }
}
