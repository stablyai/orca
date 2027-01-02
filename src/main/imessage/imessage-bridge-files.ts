// Main-thread iMessage outbound file loop: drains queued text first, paces 2s between sends, and maps refusals.
import type {
  OutboundFileItem,
  OutboundFileRefusalReason
} from '../local-connectors/outbound-files'
import type { Transport } from './imessage-transport'

const REFUSALS: Partial<Record<string, OutboundFileRefusalReason>> = {
  permission: 'permission',
  rejected: 'rejected',
  unknown: 'unknown_outcome',
  uncertain: 'unknown_outcome'
}

export async function sendIMessageFiles(
  deps: {
    generation: string
    canSend: () => boolean
    drain: () => Promise<void>
    call: Transport
  },
  replyId: string,
  files: readonly OutboundFileItem[]
) {
  if (!deps.canSend()) {
    return { sent: 0, failed: 'unreachable' as const }
  }
  await deps.drain()
  for (const [index, { path, name }] of files.entries()) {
    if (!deps.canSend()) {
      return { sent: index, failed: 'unreachable' as const }
    }
    let outcome: Awaited<ReturnType<Transport>>['outcome']
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const reply = { id: `file:${replyId}:${index}`, file: { path, name } }
        outcome = (await deps.call({ kind: 'reply', generation: deps.generation, reply })).outcome
      } catch {
        return { sent: index, failed: 'unknown_outcome' as const }
      }
      if (outcome !== 'deferred' || attempt === 2) {
        break
      }
      await new Promise((r) => setTimeout(r, 2_100))
    }
    if (outcome !== 'submitted' && outcome !== 'already-attempted') {
      return { sent: index, failed: (outcome && REFUSALS[outcome]) || ('unreachable' as const) }
    }
  }
  return { sent: files.length }
}
