import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { noteRemoteRunLinkError } from '../../db/remote-owned/remote-run-links'
import { throwIfSignalAborted } from '../../../../../shared/concurrency/abort-signal-reason'
import { importAsk } from '../paired-server-asks/paired-server-asks-loop'
import type { PairedServerAsks } from '../paired-server-asks/paired-server-asks-pull'
import type { HeldPeerConversations } from './held-peer-conversations'
import { importPeerMailItem, type PulledPeerMail } from './peer-mail-item-import'

export async function importPeerMailBatch(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  environmentId: string,
  items: z.infer<typeof PulledPeerMail>['items'],
  held: HeldPeerConversations,
  asks: PairedServerAsks | null | undefined,
  signal: AbortSignal
) {
  const through = new Map<string, number>()
  const skipped = new Set<string>()
  const failures: unknown[] = []
  const now = Date.now()
  let attempted = false
  for (const item of items) {
    throwIfSignalAborted(signal)
    const id = item.conversationId
    if (skipped.has(id) || held.isWaiting(id, now)) {
      skipped.add(id)
      continue
    }
    attempted = true
    let stored
    try {
      stored = (await importAsk(runtime, db, asks, item, signal))
        ? undefined
        : await importPeerMailItem(runtime, db, environmentId, item, signal)
    } catch (error) {
      throwIfSignalAborted(signal)
      skipped.add(id)
      failures.push(error)
      held.failed(id, item.sequence, now)
      noteRemoteRunLinkError(db, id, error)
      continue
    }
    throwIfSignalAborted(signal)
    held.read(id, item.sequence)
    through.set(id, Math.max(through.get(id) ?? 0, item.sequence))
    if (stored) {
      // Wake before the ack: a replay after a failed ack finds the row stored and stays quiet.
      runtime.notifyMessageArrived(stored.to, stored.type)
    }
  }
  if (failures.length > 0) {
    const [failure] = failures
    console.warn(
      `[orchestration] Holding back ${failures.length} conversation(s) from ${environmentId}:`,
      failure instanceof Error ? failure.message : failure
    )
  }
  return {
    acknowledgments: [...through].map(([conversationId, throughSequence]) => ({
      conversationId,
      throughSequence
    })),
    skipped: attempted ? undefined : skipped
  }
}
