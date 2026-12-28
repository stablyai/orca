import { BoundedMap } from '#shared/collections/bounded-map'
import {
  isNotificationCooldownActive,
  notificationSlotKey,
  phoneAlertPane,
  reservePhoneAlertCooldown
} from '#shared/notifications/notification-burst-cooldown'
import {
  NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS,
  NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS,
  type PushCoverageRequest,
  type PushCoverageResult
} from '../../../shared/rpc-contract/notifications/notifications-params'
import { MAX_PUSH_DELIVERIES } from './mobile-push-delivery-policy'
import { livePushTargets, type PushDispatcherRegistry } from './push-target-registry'
import { allowsMobilePushDelivery } from '../../../shared/notifications/mobile-push-alert'
import type { MobileNotificationDispatchEvent } from './notifications/runtime-mobile-notification-controller'

// Keyed news is announced once by its producer, so only its own repeat may collapse it.
function pushBurstSubject(event: { attentionKey?: string; worktreeId?: string }): string {
  return event.attentionKey ?? event.worktreeId ?? 'global'
}

// Pane keys are already host-relative here. Desktop dismissal ids still refer to the mirror.
export function pushAlertId(
  event: Pick<
    MobileNotificationDispatchEvent,
    'paneKey' | 'agentState' | 'agentTurnId' | 'attentionKey'
  >
): string | undefined {
  if (event.attentionKey) {
    return event.attentionKey.length <= NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS
      ? event.attentionKey
      : undefined
  }
  const { paneKey, agentState, agentTurnId } = event
  if (
    !paneKey ||
    !agentState ||
    !agentTurnId ||
    paneKey.length > NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS
  ) {
    return
  }
  const id = `${agentState}:${agentTurnId}:${paneKey}`
  return id.length <= NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS ? id : undefined
}

function coveragePane({ pane, subject, alertId }: PushCoverageRequest) {
  if (pane || !alertId || alertId === subject) {
    return pane
  }
  // Older mirrors sent only pushAlertId's state:turn:pane. The pane itself can contain colons.
  const [, agentState, paneKey] =
    /^(blocked|waiting|needs-input|done|finished):[^:]+:(.+)$/.exec(alertId) ?? []
  return phoneAlertPane({ source: 'agent-task-complete', agentState, paneKey })
}

const digestHolder = (tokenDigest: string): string => `digest:${tokenDigest}`

/** Room for a host's 2 s send retry after a fast failure; the asker adds network headroom on top. */
export const PUSH_COVERAGE_ANSWER_BUDGET_MS = 3_000
export const PUSH_COVERAGE_TIMEOUT_MS = PUSH_COVERAGE_ANSWER_BUDGET_MS + 1_500

/** A phone's re-paired rows share its token digest, so they share one slot; a legacy row holds its own. */
export function pushBurstHolder(deviceId: string, tokenDigest: string | undefined): string {
  return tokenDigest === undefined ? `device:${deviceId}` : digestHolder(tokenDigest)
}

/** How a mirroring host reads a mirrored session's execution host's burst slots. */
export type ExecutionHostPushCoverage = {
  /** Inside the burst, skip the phone. Later, forward a receipt for the gateway to check. */
  ask: (executionHost: string, request: PushCoverageRequest) => Promise<MirrorCoverage | undefined>
}

export type MirrorCoverage = {
  digests: ReadonlySet<string>
  receipts: ReadonlyMap<string, string>
}

/** Only a mirrored session needs its execution host's verdict. Other sends stay synchronous. */
export function mirrorCoverage(
  registry: Pick<PushDispatcherRegistry, 'listDevices'>,
  event: MobileNotificationDispatchEvent,
  coverage: ExecutionHostPushCoverage
): Promise<MirrorCoverage | undefined> | undefined {
  if (!event.executionHost) {
    return
  }
  const tokenDigests: string[] = []
  for (const { registration } of livePushTargets(registry.listDevices(), Date.now())) {
    if (!registration.tokenDigest || !allowsMobilePushDelivery(registration.filter, event)) {
      continue
    }
    tokenDigests.push(registration.tokenDigest)
    if (tokenDigests.length === NOTIFICATION_PUSH_COVERAGE_MAX_DIGESTS) {
      break
    }
  }
  if (!tokenDigests.length) {
    return
  }
  const pane = phoneAlertPane(event)
  return coverage
    .ask(event.executionHost, {
      tokenDigests,
      subject: pushBurstSubject(event),
      pane: pane && pane.key.length <= NOTIFICATION_PUSH_COVERAGE_MAX_ID_CHARS ? pane : undefined,
      alertId: pushAlertId(event)
    })
    .catch((error: unknown) => {
      console.warn('[push] Could not ask the execution host which phones it pushes:', error)
      return undefined
    })
}

const displacedSlot = (workspace: string, alertId: string) =>
  JSON.stringify([workspace, 'alert', alertId])

type LocalAlert = { id: string; question: boolean }
type QueuedPush = { digest: string; registrationId: string; receiptId?: string }

export class PushBurstSlots {
  private readonly questions = new BoundedMap<string, LocalAlert>({
    maxEntries: MAX_PUSH_DELIVERIES
  })
  private readonly reservedAt = new Map<string, number>()
  private readonly deliveries = new Map<
    string,
    {
      registrationId: string
      queued: Promise<QueuedPush | undefined>
      alert?: LocalAlert
      recordedAt: number
    }
  >()

  constructor(private readonly now: () => number = Date.now) {}

  beginAlert(event: MobileNotificationDispatchEvent): LocalAlert | undefined {
    const id = pushAlertId(event)
    if (!id) {
      return
    }
    const alert = { id, question: phoneAlertPane(event)?.needsInput === true }
    if (alert.question) {
      // Even a filtered or throttled repeat supersedes the previous question's receipt.
      this.questions.set(notificationSlotKey(pushBurstSubject(event), id), alert)
    }
    return alert
  }

  reserve(holder: string, event: MobileNotificationDispatchEvent, at: number): string[] | null {
    const workspace = notificationSlotKey(holder, pushBurstSubject(event))
    const slots = reservePhoneAlertCooldown(
      this.reservedAt,
      workspace,
      event,
      at,
      2 * MAX_PUSH_DELIVERIES
    )
    for (const slot of slots ?? []) {
      const previous = this.deliveries.get(slot)
      this.deliveries.delete(slot)
      if (slot !== workspace && previous?.alert?.question) {
        const key = displacedSlot(workspace, previous.alert.id)
        this.deliveries.delete(key)
        this.deliveries.set(key, previous)
      }
    }
    return slots
  }

  recordDelivery(
    slots: string[],
    registrationId: string,
    queued: Promise<QueuedPush | undefined>,
    alert?: LocalAlert
  ): void {
    const delivery = { registrationId, queued, alert, recordedAt: this.now() }
    for (const slot of slots) {
      this.deliveries.set(slot, delivery)
      if (this.deliveries.size > 3 * MAX_PUSH_DELIVERIES) {
        const oldest = this.deliveries.keys().next()
        if (!oldest.done) {
          this.deliveries.delete(oldest.value)
        }
      }
    }
  }

  private coverageSlot(
    workspace: string,
    pane: PushCoverageRequest['pane'],
    alertId: string | undefined,
    now: number
  ): string {
    if (!pane) {
      return workspace
    }
    const key = notificationSlotKey(workspace, pane.key)
    // Keep the original receipt available after another pane opens the next workspace window.
    if (
      pane.needsInput ||
      isNotificationCooldownActive(this.reservedAt.get(key), now) ||
      (alertId && this.deliveries.get(key)?.alert?.id === alertId)
    ) {
      return key
    }
    return workspace
  }

  async coveredDigests(
    registry: Pick<PushDispatcherRegistry, 'listDevices'>,
    request: PushCoverageRequest
  ): Promise<PushCoverageResult> {
    const askedAt = this.now()
    const pane = coveragePane(request)
    const question =
      pane?.needsInput && request.alertId
        ? this.questions.peek(notificationSlotKey(request.subject, request.alertId))
        : undefined
    // A stalled retry must not cost the other phones their coverage.
    let answerNow = (): void => {}
    const late = new Promise<undefined>((resolve) => {
      answerNow = () => resolve(undefined)
    })
    const timer = setTimeout(answerNow, PUSH_COVERAGE_ANSWER_BUDGET_MS)
    timer.unref?.()
    try {
      const read = async (digest: string, slot: string, deadline = late) => {
        const at = this.reservedAt.get(slot)
        const delivery = this.deliveries.get(slot)
        if (!delivery) {
          return
        }
        const held = isNotificationCooldownActive(at, askedAt)
        const sameAlert =
          !!request.alertId &&
          request.alertId === delivery.alert?.id &&
          (!delivery.alert.question || delivery.alert === question)
        if (!held && (askedAt < delivery.recordedAt || !sameAlert)) {
          return
        }
        const queued = await Promise.race([delivery.queued, deadline])
        if (queued?.digest !== digest || (!held && !queued.receiptId)) {
          return
        }
        // Legacy peers decide at ask time, even if a send retry crosses five seconds.
        const covers = (time: number) =>
          held && (!request.alertId || !queued.receiptId || isNotificationCooldownActive(at, time))
        return { queued, covers, sameAlert }
      }

      const answers = await Promise.all(
        Array.from(new Set(request.tokenDigests), async (digest) => {
          const workspace = notificationSlotKey(digestHolder(digest), request.subject)
          const slot = this.coverageSlot(workspace, pane, request.alertId, askedAt)
          const delivery = this.deliveries.get(slot)
          const current = read(digest, slot).catch(() => undefined)
          // A mirror can retry this pane's own failed send even during a later workspace burst.
          const own = request.alertId && delivery?.alert?.id === request.alertId
          const fallback = pane?.needsInput
            ? question && displacedSlot(workspace, question.id)
            : !own && slot !== workspace && workspace
          if (
            !fallback ||
            !this.deliveries.has(fallback) ||
            delivery === this.deliveries.get(fallback)
          ) {
            return [await current]
          }
          const deadline = current.then((answer) => (answer ? undefined : late))
          const other = await read(digest, fallback, deadline)
          // A sibling phone's retry may outlive the workspace hold. Keep the pane's answer then.
          const until =
            request.tokenDigests.length > 1 ? askedAt + PUSH_COVERAGE_ANSWER_BUDGET_MS : this.now()
          if (!other?.covers(until) || other.queued.registrationId !== delivery?.registrationId) {
            return [await current, other]
          }
          // Keep a pane reply that arrives before the final registration and cooldown check.
          const replies = [other]
          void current.then((answer) => {
            if (answer) {
              replies.push(answer)
            }
          })
          return replies
        })
      )
      // A different phone's retry can outlast both a pairing and the burst.
      const registered = new Map(
        registry
          .listDevices()
          .map(({ pushRegistration: reg }) => [reg?.registrationId, reg?.tokenDigest])
      )
      const now = this.now()
      const coveredTokenDigests: string[] = []
      const receipts: NonNullable<PushCoverageResult['receipts']> = []
      for (const candidates of answers) {
        for (const answer of candidates) {
          if (!answer || registered.get(answer.queued.registrationId) !== answer.queued.digest) {
            continue
          }
          const { queued, covers, sameAlert } = answer
          if (covers(now)) {
            coveredTokenDigests.push(queued.digest)
            break
          } else if (sameAlert && queued.receiptId && now >= askedAt) {
            receipts.push({ tokenDigest: queued.digest, receiptId: queued.receiptId })
            break
          }
        }
      }
      return { coveredTokenDigests, ...(receipts.length ? { receipts } : {}) }
    } finally {
      answerNow()
      clearTimeout(timer)
    }
  }
}
