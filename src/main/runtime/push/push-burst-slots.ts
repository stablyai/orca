import { reserveNotificationCooldown } from '../../../shared/notifications/notification-burst-cooldown'
import type { NotificationPushCoverageRequest } from '../../../shared/rpc-contract/notifications/notifications-params'
import { AGENT_DONE_QUIET_MS } from '../../../shared/agent-status/lifecycle/agent-transitions'
import { SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS } from '../../../shared/notifications/terminal-notification-timing'

// Keyed news is announced once by its producer, so only its own repeat may collapse it.
export function pushBurstSubject(event: { attentionKey?: string; worktreeId?: string }): string {
  return event.attentionKey ?? event.worktreeId ?? 'global'
}

function slotKey(holder: string, subject: string): string {
  return JSON.stringify([holder, subject])
}

const digestHolder = (tokenDigest: string): string => `digest:${tokenDigest}`

/** Room for a host's 2 s send retry after a fast failure; the asker adds network headroom on top. */
export const PUSH_COVERAGE_ANSWER_BUDGET_MS = 3_000

/** Network and IPC headroom between the mirror's alert and its coverage ask reaching this host. */
const PUSH_COVERAGE_WINDOW_MARGIN_MS = 2_000

/** A hidden desktop's parked mirror alerts after its wake hold and quiet window, so coverage outlives the burst cooldown. */
export const PUSH_COVERAGE_WINDOW_MS =
  SESSION_MIRROR_ATTENTION_WAKE_HOLD_MS +
  AGENT_DONE_QUIET_MS +
  PUSH_COVERAGE_ANSWER_BUDGET_MS +
  PUSH_COVERAGE_WINDOW_MARGIN_MS

const MAX_COVERED_SLOTS = 512

function isCoverageFresh(at: number, now: number): boolean {
  // Two-sided, as the burst cooldown, so a backwards clock step releases coverage.
  return Math.abs(now - at) < PUSH_COVERAGE_WINDOW_MS
}

type CoveredDelivery = { at: number; deliveredDigest: Promise<string | undefined> }

/** A phone's re-paired rows share its token digest, so they share one slot; a legacy row holds its own. */
export function pushBurstHolder(deviceId: string, tokenDigest: string | undefined): string {
  return tokenDigest === undefined ? `device:${deviceId}` : digestHolder(tokenDigest)
}

/** How a mirroring host reads a mirrored session's execution host's burst slots. */
export type ExecutionHostPushCoverage = {
  /** Token digests of phones the execution host already pushed; empty when it can't say. */
  ask: (
    executionHost: string,
    request: NotificationPushCoverageRequest
  ) => Promise<ReadonlySet<string>>
}

type SlotDevice = { pushRegistration?: { tokenDigest?: string } }

/** One push per phone and subject per cooldown, whichever host's push the gateway took first. */
export class PushBurstSlots {
  private readonly reservedAt = new Map<string, number>()
  // Per slot, each push of the coverage window: the token digest of the registration the gateway took it for.
  private readonly coverage = new Map<string, CoveredDelivery[]>()

  /** The slot this push holds for a pushBurstHolder key, or null while an earlier push holds it. */
  reserve(holder: string, subject: string, at: number): string | null {
    const slot = slotKey(holder, subject)
    return reserveNotificationCooldown(this.reservedAt, slot, at) ? slot : null
  }

  recordDelivery(slot: string, deliveredDigest: Promise<string | undefined>): void {
    const at = this.reservedAt.get(slot)
    if (at === undefined) {
      return
    }
    for (const [key, deliveries] of this.coverage) {
      const fresh = deliveries.filter((delivery) => isCoverageFresh(delivery.at, at))
      if (fresh.length === 0) {
        this.coverage.delete(key)
      } else if (fresh.length < deliveries.length) {
        this.coverage.set(key, fresh)
      }
    }
    // Re-insert so the oldest slot is first when the cap evicts.
    const deliveries = this.coverage.get(slot) ?? []
    this.coverage.delete(slot)
    this.coverage.set(slot, [...deliveries, { at, deliveredDigest }])
    if (this.coverage.size > MAX_COVERED_SLOTS) {
      const oldest = this.coverage.keys().next()
      if (!oldest.done) {
        this.coverage.delete(oldest.value)
      }
    }
  }

  /** Of the asked phones, those a push the gateway took covers for the subject within the coverage window. */
  async coveredDigests(
    devices: readonly SlotDevice[],
    request: NotificationPushCoverageRequest,
    now: number
  ): Promise<string[]> {
    const registered = new Set(
      devices.flatMap(({ pushRegistration }) => pushRegistration?.tokenDigest ?? [])
    )
    const asked = [...new Set(request.tokenDigests)].filter((digest) => registered.has(digest))
    // Answer before the asker gives up, so one stalled retry doesn't cost the other phones their coverage.
    let answerNow = (): void => {}
    const late = new Promise<undefined>((resolve) => {
      answerNow = () => resolve(undefined)
    })
    const timer = setTimeout(answerNow, PUSH_COVERAGE_ANSWER_BUDGET_MS)
    timer.unref?.()
    try {
      const answers = asked.map(async (digest) => {
        const deliveries = (
          this.coverage.get(slotKey(digestHolder(digest), request.subject)) ?? []
        ).filter((delivery) => isCoverageFresh(delivery.at, now))
        const delivered = await Promise.all(
          deliveries.map((delivery) => Promise.race([delivery.deliveredDigest, late]))
        )
        return delivered.includes(digest) ? [digest] : []
      })
      return (await Promise.all(answers)).flat()
    } finally {
      clearTimeout(timer)
    }
  }
}
