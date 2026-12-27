import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'
import {
  PEER_WORKER_REPORT_PAGE_SIZE,
  type PeerWorkerReport
} from '../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import type { OrchestrationDb } from '../orchestration-db'
import type { RemoteServerPin } from '../remote-owned/remote-run-links'
import { orchestrationReader } from '../reader-worker/orchestration-reader-client'
import { confirmedWorkerReportIds, type ReportPosition } from './peer-worker-report-queries'

const positions = new WeakMap<OrchestrationDb, BoundedMap<string, ReportPosition>>()

// A queued reader can wait behind unrelated work. Leave the cursor in place and retry on the next pull.
async function optionalRead<T>(read: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController()
  try {
    return await withTimeout(read(controller.signal), 1_000, undefined)
  } finally {
    controller.abort()
  }
}

// Keep a cursor across reader restarts. An unread report must not hold up later completions.
export async function peerWorkerReports(
  db: OrchestrationDb,
  peer: string
): Promise<PeerWorkerReport[]> {
  let cursors = positions.get(db)
  if (!cursors) {
    cursors = new BoundedMap({ maxEntries: 128 })
    positions.set(db, cursors)
  }
  const page = await optionalRead((signal) =>
    orchestrationReader().read(
      db,
      'peerWorkerReportPage',
      {
        peer,
        cursor: cursors.get(peer),
        limit: PEER_WORKER_REPORT_PAGE_SIZE
      },
      signal
    )
  )
  if (!page) {
    return []
  }
  if (page.next) {
    cursors.set(peer, page.next)
  } else {
    cursors.delete(peer)
  }
  return page.reports
}

export async function peerMailAcknowledgment(
  db: OrchestrationDb,
  pin: RemoteServerPin,
  through: ReadonlyMap<string, number>,
  reports: PeerWorkerReport[]
) {
  // Failed receipt lookups can retry on later pulls without losing normal delivery acknowledgments.
  const readReports = reports.length
    ? await optionalRead((signal) =>
        orchestrationReader().read(db, 'consumedWorkerReports', { pin, reports }, signal)
      )
    : undefined
  if (!through.size && !readReports?.length) {
    return undefined
  }
  return {
    ...(readReports?.length ? { readReports } : {}),
    acknowledgments: [...through].map(([conversationId, throughSequence]) => ({
      conversationId,
      throughSequence
    }))
  }
}

export function settleReadPeerWorkerReports(
  db: OrchestrationDb,
  peer: string,
  reports: PeerWorkerReport[]
) {
  db.inbox.markAsReadAndDelivered(() => confirmedWorkerReportIds(db, peer, reports), {
    kind: 'orca'
  })
}
