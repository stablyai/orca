import {
  CONNECTOR_CLIENT_LIMITS,
  ConnectorDelivery,
  ConnectorDeliveryId,
  type ConnectorConversation,
  type ConnectorDeliveryResult
} from '../../shared/connectors/connector-cloud-contract'
import { opaqueSlackPlaceFromRef, parseSlackPlace } from '../../shared/connectors/slack-place'
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import { parseBotItemAskChoice } from '../bots/bot-item-question-origin-card'
import {
  connectorThreadNote,
  type ConnectorMessageTiming
} from '../../shared/connector-asker-prompt'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { placeLaunchTarget } from './connector-places'
import { UNKNOWN_SHARE_REFUSAL } from '../../shared/connector-share-contract'
import type { ConnectorMachine } from './connector-machine'
import { mutedDeliveryResult } from './connector-thread-mute'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { connectorDeliveryReply } from '../external-conversations/connector-acknowledgement'
import { deliveryNote } from './connector-delivery-notes'
import { recordedInTurn } from './connector-delivery-automations'

export type DispatchedDelivery = {
  deliveryId: string
  received: boolean
  done: Promise<ConnectorDeliveryResult>
  /** Confirm pickup only after the delivery's admission is known. */
  waitForAdmission?: true
  /** Held by a thread's mute: whether it went on carrying its batch's later sends, once decided. */
  carriedLater?: Promise<boolean>
}

function settle(call: () => Promise<ConnectorDeliveryResult>): Promise<ConnectorDeliveryResult> {
  let running: Promise<ConnectorDeliveryResult>
  try {
    running = call()
  } catch (error) {
    running = Promise.reject(error)
  }
  return running.catch((error: unknown): ConnectorDeliveryResult => ({
    outcome: 'refused',
    reason: error instanceof Error && error.message ? error.message : 'failed'
  }))
}

/** The receipt of a delivery an earlier process received; one still running can fail, and is then unknown. */
export async function recordedDeliveryResult(
  seam: ExternalConversationSeam,
  conversation: ConnectorConversation,
  deliveryId: string
): Promise<ConnectorDeliveryResult> {
  return await seam.receipts.recorded(conversation, deliveryId).then(
    (recorded) => recorded ?? { outcome: 'unknown', reason: 'no_local_record' },
    (error: unknown) => ({
      outcome: 'unknown',
      reason: error instanceof Error && error.message ? error.message : 'failed'
    })
  )
}

export type DispatchMachine = Pick<
  ConnectorMachine,
  | 'runTrigger'
  | 'webhookNotice'
  | 'turnAutomations'
  | 'prEvent'
  | 'threadMute'
  | 'shareResolved'
  | 'shareAccept'
  | 'shareDeclined'
  | 'shareSend'
>
export type RequestDelivery = Extract<ConnectorDelivery, { kind: 'start' | 'send' }>
export type SendDelivery = Extract<ConnectorDelivery, { kind: 'send' }>
export type ThreadDelivery = Extract<
  ConnectorDelivery,
  { kind: 'start' | 'send' | 'answer' | 'cancel' }
>
const requestText = (delivery: RequestDelivery) =>
  delivery.kind === 'start' ? delivery.prompt : delivery.text

function sentTiming(
  delivery: RequestDelivery,
  msLeft: (expiresAt: number) => number
): { sent?: ConnectorMessageTiming } {
  if (delivery.askedAt === undefined) {
    return {}
  }
  const cloudNow = delivery.expiresAt - msLeft(delivery.expiresAt)
  return {
    sent: { askedAt: delivery.askedAt, waitedMs: Math.max(0, cloudNow - delivery.askedAt) }
  }
}

export function dispatchDelivery(
  seam: ExternalConversationSeam,
  host: ExternalConversationHost,
  machine: DispatchMachine,
  raw: unknown,
  msLeft: (expiresAt: number) => number,
  later: readonly SendDelivery[] = [],
  outboxAccount: string | null = null,
  carriedBefore?: Promise<boolean>
): DispatchedDelivery | null {
  const parsed = ConnectorDelivery.safeParse(raw)
  if (!parsed.success) {
    const id = ConnectorDeliveryId.safeParse(raw)
    return id.success ? refuse(id.data.deliveryId, { outcome: 'unsupported' }) : null
  }
  const delivery = parsed.data
  const laterTexts = later.map((next) => ({
    text: next.text,
    ...(next.asker ? { asker: next.asker } : {}),
    ...sentTiming(next, msLeft)
  }))
  const together = laterTexts.length > 0 ? { later: laterTexts } : {}
  const laterAutomations = later.flatMap((next) => next.automations ?? [])
  const { deliveryId } = delivery
  if (msLeft(delivery.expiresAt) < CONNECTOR_CLIENT_LIMITS.minDeadlineLeftMs) {
    return refuse(deliveryId, { outcome: 'expired' })
  }
  if (delivery.kind === 'trigger') {
    return doneOnly(deliveryId, machine.runTrigger, delivery, 'automation_not_listening')
  }
  if (delivery.kind === 'webhook_notice') {
    return doneOnly(deliveryId, machine.webhookNotice, delivery, 'webhook_not_found')
  }
  // Sharing off: no share delivery runs (unsupported), so nothing is written; the cloud keeps it.
  const shares: Partial<DispatchMachine> = teamSharingOn() ? machine : {}
  // Done once the bot's share list or the teammate's offer is written, so the share's next
  // delivery (an accept after its resolve) never runs before it.
  if (delivery.kind === 'share_resolved') {
    return doneOnly(deliveryId, shares.shareResolved, delivery, UNKNOWN_SHARE_REFUSAL)
  }
  if (delivery.kind === 'share_accept') {
    return doneOnly(deliveryId, shares.shareAccept, delivery, UNKNOWN_SHARE_REFUSAL)
  }
  if (delivery.kind === 'share_declined') {
    return doneOnly(deliveryId, shares.shareDeclined, delivery, UNKNOWN_SHARE_REFUSAL)
  }
  if (delivery.kind === 'share_send') {
    const take = shares.shareSend
    // Done once the message is in the chat's journal, or refused with why.
    return take
      ? { deliveryId, received: false, done: settle(() => take.deliver(delivery)) }
      : refuse(deliveryId, { outcome: 'unsupported' })
  }
  if (delivery.kind === 'pr_event') {
    const hold = machine.prEvent
    return hold
      ? {
          deliveryId,
          received: false,
          done: settle(() => hold(delivery).then(() => ({ outcome: 'accepted' })))
        }
      : refuse(deliveryId, { outcome: 'unsupported' })
  }
  // Fail closed until host-side item_answer admission is wired; never fall through to chat.
  if (delivery.kind === 'item_answer') {
    return refuse(deliveryId, { outcome: 'unsupported' })
  }
  const startTarget = delivery.kind === 'start' ? placeLaunchTarget(delivery.placeId) : null
  if (delivery.kind === 'start' && !startTarget) {
    return refuse(deliveryId, { outcome: 'unsupported' })
  }
  const isRequest = delivery.kind === 'start' || delivery.kind === 'send'
  const place =
    isRequest && opaqueSlackPlaceFromRef(delivery.conversation, delivery.asker?.messageRef, later)
  if (place) {
    seam.noteSlackPlace(delivery.conversation, place)
  }
  if (delivery.kind === 'send') {
    const heldByMute = seam.receipts.heldByMute(delivery.conversation, deliveryId, [delivery.text])
    if (heldByMute) {
      const done = settle(async () => mutedDeliveryResult(delivery, await heldByMute))
      return { deliveryId, received: false, done }
    }
  }
  const knownRequest = isRequest && seam.receipts.known(delivery.conversation, deliveryId)
  if (isRequest && !knownRequest) {
    const [method, args] =
      delivery.kind === 'start'
        ? (['connector.start', [delivery.agent, startTarget, delivery.prompt]] as const)
        : (['connector.mute', [requestText(delivery)]] as const)
    const record = (handled: () => Promise<Delivery>) =>
      seam.receipts.run(delivery.conversation, deliveryId, method, [...args], async () =>
        mutedDeliveryResult(delivery, await handled())
      )
    const muted = machine.threadMute?.(delivery, record, carriedBefore)
    if (muted) {
      const alone = { ...machine, threadMute: undefined }
      let carried = (_carries: boolean): void => {}
      const carriedLater = new Promise<boolean>((resolve) => (carried = resolve))
      const done = settle(async (): Promise<ConnectorDeliveryResult> => {
        try {
          const result = await muted.decided
          if (result === 'carried') {
            return { outcome: 'accepted' }
          }
          if (result !== 'send') {
            return result
          }
          const sent = dispatchDelivery(seam, host, alone, delivery, msLeft, later, outboxAccount)
          carried(sent?.received === true)
          return sent ? await sent.done : { outcome: 'unsupported' }
        } finally {
          carried(false)
        }
      })
      return { deliveryId, received: false, done, carriedLater }
    }
  }
  const key = delivery.conversation
  const reply = connectorDeliveryReply(
    outboxAccount,
    delivery,
    later,
    outboxAccount && isRequest && key.source === 'slack' && parseSlackPlace(key.externalId) === null
      ? seam.slackPlaceOf(key)
      : null
  )
  const prepareAutomations = (request: RequestDelivery) =>
    request.automations?.length || laterAutomations.length
      ? (machine.turnAutomations?.([...(request.automations ?? []), ...laterAutomations]) ?? null)
      : null
  let done: Promise<ConnectorDeliveryResult>
  switch (delivery.kind) {
    case 'start': {
      const target = startTarget!
      const isItemAskChoice = parseBotItemAskChoice(delivery.choice) !== null
      const { agent, prompt, asker, choice } = delivery
      const inTurn = knownRequest || isItemAskChoice ? null : prepareAutomations(delivery)
      const thread = asker ? connectorThreadNote(key.source, asker) : null
      const input = {
        agent,
        target,
        prompt,
        ...(asker ? { asker } : {}),
        ...(choice ? { choice } : {}),
        ...deliveryNote(delivery, later, inTurn, thread),
        ...sentTiming(delivery, msLeft),
        ...together,
        ...reply
      }
      done = recordedInTurn(
        seam,
        key,
        settle(async () => (await seam.start(host, key, deliveryId, input)).initial),
        // An admitted receipt may have committed before the automation history was recorded.
        () => (isItemAskChoice ? null : knownRequest ? prepareAutomations(delivery) : inTurn)
      )
      break
    }
    case 'send': {
      const isItemAskChoice = parseBotItemAskChoice(delivery.choice) !== null
      const inTurn = knownRequest || isItemAskChoice ? null : prepareAutomations(delivery)
      const { text, asker, choice } = delivery
      const message = {
        text,
        ...(asker ? { asker } : {}),
        ...(choice ? { choice } : {}),
        ...(delivery.resume ? { resume: true as const } : {}),
        ...deliveryNote(delivery, later, inTurn),
        ...sentTiming(delivery, msLeft),
        ...together,
        ...reply
      }
      done = recordedInTurn(
        seam,
        key,
        settle(() => seam.send(host, key, deliveryId, message)),
        () => (isItemAskChoice ? null : knownRequest ? prepareAutomations(delivery) : inTurn)
      )
      break
    }
    case 'answer': {
      const choice =
        delivery.text !== undefined ? { text: delivery.text } : { optionId: delivery.optionId! }
      done = settle(() => seam.answer(host, key, delivery.promptId, choice))
      break
    }
    case 'cancel':
      done = settle(() => seam.cancel(host, key, deliveryId, delivery.turnId))
      break
  }
  const waitForAdmission =
    (outboxAccount && (delivery.kind === 'start' || delivery.kind === 'send')) ||
    // A saved start can replay a muted outcome even when the reply outbox is off.
    (delivery.kind === 'start' && knownRequest)
  return {
    deliveryId,
    received: true,
    done,
    ...(waitForAdmission ? { waitForAdmission: true as const } : {})
  }
}

/** A delivery the machine handles as a whole, confirmed only by its done; false is `refusal`. */
function doneOnly<T>(
  deliveryId: string,
  handle: ((delivery: T) => Promise<boolean>) | undefined,
  delivery: T,
  refusal: string
): DispatchedDelivery {
  if (!handle) {
    return refuse(deliveryId, { outcome: 'unsupported' })
  }
  const done = settle(async () =>
    (await handle(delivery)) ? { outcome: 'accepted' } : { outcome: 'refused', reason: refusal }
  )
  return { deliveryId, received: false, done }
}
export function refuse(deliveryId: string, result: ConnectorDeliveryResult): DispatchedDelivery {
  return { deliveryId, received: false, done: Promise.resolve(result) }
}
