import {
  CONNECTOR_CLIENT_LIMITS,
  ConnectorDelivery,
  ConnectorDeliveryId,
  type ConnectorConversation,
  type ConnectorDeliveryResult
} from '#shared/connectors/connector-cloud-contract'
import { opaqueSlackPlaceFromRef, parseSlackPlace } from '#shared/connectors/slack-place'
import { teamSharingOn } from '../bots/team-share/team-sharing-switch'
import { isBotItemAskChoicePostId } from '../bots/items/bot-item-question-origin-card'
import { connectorThreadNote } from '#shared/connector-asker-prompt'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { placeLaunchTarget } from './connector-places'
import { UNKNOWN_SHARE_REFUSAL } from '#shared/connectors/connector-share-contract'
import type { ConnectorMachine } from './connector-machine'
import { mutedDeliveryResult } from './connector-thread-mute'
import type {
  ConnectorMessage,
  Delivery
} from '../external-conversations/external-conversation-types'
import type { ExternalConversationBot } from '#shared/connectors/external-conversation-link'
import { connectorDeliveryReply } from '../external-conversations/connector-acknowledgement'
import { resultOfError } from './connector-deliver-again'
import { deliveryNote, sentTiming } from './connector-delivery-notes'
import { recordedInTurn } from './connector-delivery-automations'
import type { TurnAutomations } from './connector-turn-automations'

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
  return running.catch(resultOfError)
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
  | 'fileWanted'
  | 'threadMute'
  | 'shareResolved'
  | 'shareAccept'
  | 'shareDeclined'
  | 'shareSend'
  | 'itemAnswer'
>
export type RequestDelivery = Extract<ConnectorDelivery, { kind: 'start' | 'send' }>
export type SendDelivery = Extract<ConnectorDelivery, { kind: 'send' }>
export type ThreadDelivery = Extract<
  ConnectorDelivery,
  { kind: 'start' | 'send' | 'answer' | 'cancel' }
>
const requestText = (delivery: RequestDelivery) =>
  delivery.kind === 'start' ? delivery.prompt : delivery.text

function isThreadDelivery(delivery: ConnectorDelivery): delivery is ThreadDelivery {
  return (
    delivery.kind === 'start' ||
    delivery.kind === 'send' ||
    delivery.kind === 'answer' ||
    delivery.kind === 'cancel'
  )
}

/** A delivery outside a thread's conversation: one handler of the machine does all of it. */
function dispatchToHandler(
  delivery: Exclude<ConnectorDelivery, ThreadDelivery>,
  host: ExternalConversationHost,
  machine: DispatchMachine,
  shares: Partial<DispatchMachine>
): DispatchedDelivery {
  const { deliveryId } = delivery
  // Done once the bot's share list or the teammate's offer is written, so the share's next
  // delivery (an accept after its resolve) never runs before it.
  switch (delivery.kind) {
    case 'trigger':
      return doneOnly(
        deliveryId,
        machine.runTrigger,
        { ...delivery, account: host.account },
        'automation_not_listening'
      )
    case 'webhook_notice':
      return doneOnly(deliveryId, machine.webhookNotice, delivery, 'webhook_not_found')
    case 'file_wanted':
      return doneOnly(deliveryId, machine.fileWanted, delivery, 'file_gone')
    case 'share_resolved':
      return doneOnly(deliveryId, shares.shareResolved, delivery, UNKNOWN_SHARE_REFUSAL)
    case 'share_accept':
      return doneOnly(deliveryId, shares.shareAccept, delivery, UNKNOWN_SHARE_REFUSAL)
    case 'share_declined':
      return doneOnly(deliveryId, shares.shareDeclined, delivery, UNKNOWN_SHARE_REFUSAL)
    case 'share_send':
      return doneResult(deliveryId, shares.shareSend && (() => shares.shareSend!.deliver(delivery)))
    case 'pr_event':
      return doneResult(
        deliveryId,
        machine.prEvent && (() => machine.prEvent!(delivery).then(() => ({ outcome: 'accepted' })))
      )
    case 'item_answer':
      return doneResult(deliveryId, machine.itemAnswer && (() => machine.itemAnswer!(delivery)))
  }
}

/** A new request its thread's mute holds; null when it goes to the agent now. */
function dispatchThroughMute(
  seam: ExternalConversationSeam,
  machine: DispatchMachine,
  delivery: RequestDelivery,
  startTarget: ExternalConversationBot | null,
  carriedBefore: Promise<boolean> | undefined,
  dispatchAlone: (alone: DispatchMachine) => DispatchedDelivery | null
): DispatchedDelivery | null {
  const { deliveryId } = delivery
  const [method, args] =
    delivery.kind === 'start'
      ? (['connector.start', [delivery.agent, startTarget, delivery.prompt]] as const)
      : (['connector.mute', [requestText(delivery)]] as const)
  const record = (handled: () => Promise<Delivery>) =>
    seam.receipts.run(delivery.conversation, deliveryId, method, [...args], async () =>
      mutedDeliveryResult(delivery, await handled())
    )
  const muted = machine.threadMute?.(delivery, record, carriedBefore)
  if (!muted) {
    return null
  }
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
      const sent = dispatchAlone(alone)
      carried(sent?.received === true)
      return sent ? await sent.done : { outcome: 'unsupported' }
    } finally {
      carried(false)
    }
  })
  return { deliveryId, received: false, done, carriedLater }
}

/** What goes with a request besides its own words: later sends read with it, and its reply's account. */
type RequestExtras = Pick<ConnectorMessage, 'later' | 'reply'>

function startInput(
  delivery: Extract<RequestDelivery, { kind: 'start' }>,
  target: ExternalConversationBot,
  later: readonly SendDelivery[],
  inTurn: TurnAutomations | null,
  msLeft: (expiresAt: number) => number,
  extras: RequestExtras
) {
  const { agent, prompt, asker, choice } = delivery
  const thread = asker ? connectorThreadNote(delivery.conversation.source, asker) : null
  return {
    agent,
    target,
    prompt,
    ...(asker ? { asker } : {}),
    ...(choice ? { choice } : {}),
    ...deliveryNote(delivery, later, inTurn, thread),
    ...sentTiming(delivery, msLeft),
    ...extras
  }
}

function sendMessage(
  delivery: SendDelivery,
  later: readonly SendDelivery[],
  inTurn: TurnAutomations | null,
  msLeft: (expiresAt: number) => number,
  extras: RequestExtras
) {
  const { text, asker, choice } = delivery
  return {
    text,
    ...(asker ? { asker } : {}),
    ...(choice ? { choice } : {}),
    ...(delivery.resume ? { resume: true as const } : {}),
    ...deliveryNote(delivery, later, inTurn),
    ...sentTiming(delivery, msLeft),
    ...extras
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
  // Sharing off: no share delivery runs (unsupported), so nothing is written; the cloud keeps it.
  const shares: Partial<DispatchMachine> = teamSharingOn() ? machine : {}
  if (!isThreadDelivery(delivery)) {
    return dispatchToHandler(delivery, host, machine, shares)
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
    const muted = dispatchThroughMute(
      seam,
      machine,
      delivery,
      startTarget,
      carriedBefore,
      (alone) => dispatchDelivery(seam, host, alone, delivery, msLeft, later, outboxAccount)
    )
    if (muted) {
      return muted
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
  const extras = { ...together, ...reply }
  const prepareAutomations = (request: RequestDelivery) =>
    request.automations?.length || laterAutomations.length
      ? (machine.turnAutomations?.([...(request.automations ?? []), ...laterAutomations]) ?? null)
      : null
  const automationsOf = (request: RequestDelivery) => {
    const isItemAskChoice = isBotItemAskChoicePostId(request.choice)
    const inTurn = knownRequest || isItemAskChoice ? null : prepareAutomations(request)
    return {
      inTurn,
      // An admitted receipt may have committed before the automation history was recorded.
      toRecord: () => (isItemAskChoice ? null : knownRequest ? prepareAutomations(request) : inTurn)
    }
  }
  let done: Promise<ConnectorDeliveryResult>
  switch (delivery.kind) {
    case 'start': {
      const { inTurn, toRecord } = automationsOf(delivery)
      const input = startInput(delivery, startTarget!, later, inTurn, msLeft, extras)
      done = recordedInTurn(
        seam,
        key,
        settle(async () => (await seam.start(host, key, deliveryId, input)).initial),
        toRecord
      )
      break
    }
    case 'send': {
      const { inTurn, toRecord } = automationsOf(delivery)
      const message = sendMessage(delivery, later, inTurn, msLeft, extras)
      done = recordedInTurn(
        seam,
        key,
        settle(() => seam.send(host, key, deliveryId, message)),
        toRecord
      )
      break
    }
    case 'answer': {
      const choice =
        delivery.text !== undefined ? { text: delivery.text } : { optionId: delivery.optionId! }
      const meta = {
        deliveryId,
        ...(delivery.asker ? { asker: delivery.asker } : {}),
        ...sentTiming(delivery, msLeft),
        ...reply
      }
      done = settle(() => seam.answer(host, key, delivery.promptId, choice, meta))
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
const doneOnly = <T>(
  deliveryId: string,
  handle: ((delivery: T) => Promise<boolean>) | undefined,
  delivery: T,
  refusal: string
): DispatchedDelivery =>
  doneResult(
    deliveryId,
    handle &&
      (async () =>
        (await handle(delivery))
          ? { outcome: 'accepted' }
          : { outcome: 'refused', reason: refusal })
  )
const doneResult = (
  deliveryId: string,
  run: (() => Promise<ConnectorDeliveryResult>) | undefined
): DispatchedDelivery =>
  run
    ? { deliveryId, received: false, done: settle(run) }
    : refuse(deliveryId, { outcome: 'unsupported' })
export function refuse(deliveryId: string, result: ConnectorDeliveryResult): DispatchedDelivery {
  return { deliveryId, received: false, done: Promise.resolve(result) }
}
