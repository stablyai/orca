// A conversation event as the cloud reads it; one a cloud can't read (by its hello's features) is left out.
import {
  cloudConversation,
  CONNECTOR_CLIENT_LIMITS,
  CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE,
  type ConnectorCloudFeature,
  type ConnectorEvent
} from '#shared/connectors/connector-cloud-contract'
import {
  CONNECTOR_CLOUD_LONG_ANSWERS_FEATURE,
  CONNECTOR_CLOUD_PROMPTS_CLOSED_FEATURE,
  CONNECTOR_CLOUD_TURN_ACTIVITY_FEATURE,
  CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE,
  CONNECTOR_REPLIES_PAUSED_FEATURE,
  CONNECTOR_REPLIES_STOP_COVERED_FEATURE
} from '#shared/connector-cloud-features'
import { CONNECTOR_LONG_ANSWER_BYTES } from '#shared/connectors/connector-turn-activity-contract'
import { SLACK_MIRROR_FEATURE } from '#shared/connectors/connector-slack-mirror-contract'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { capAnswer, jsonBytes, unsupported, wirePrompt } from './connector-snapshot'
import { redactLocalPaths } from '#shared/connectors/slack-local-paths'
import { openFoldedQuotes } from '#shared/markdown/folded-quote-mark'
import { isSlackConversation } from './connector-slack-text'

/** Within the per-event cap. */
function promptEvent(event: Extract<ConnectorEvent, { kind: 'prompt' }>): ConnectorEvent {
  return jsonBytes(event) <= CONNECTOR_CLIENT_LIMITS.maxEventBytes
    ? event
    : { ...event, prompt: unsupported(event.prompt) }
}

/** `cloudFeatures`: what the cloud's hello answer listed; an event it can't read is left out. */
export function toConnectorEvent(
  event: ConversationEvent,
  cloudFeatures: ReadonlySet<string>
): ConnectorEvent | null {
  const conversation = cloudConversation(event.conversation)
  if (!conversation) {
    return null
  }
  const { paneKey } = event
  switch (event.kind) {
    case 'linked':
      return {
        kind: 'linked',
        conversation,
        paneKey,
        agent: event.agent,
        ...(event.actsFor ? { actsFor: event.actsFor } : {})
      }
    case 'unlinked':
      return cloudFeatures.has('threads.owner' satisfies ConnectorCloudFeature)
        ? { kind: 'unlinked', conversation, paneKey }
        : null
    case 'prompt':
      if (
        event.prompt.raisedBy === 'orca' &&
        !cloudFeatures.has(CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE)
      ) {
        return null
      }
      return promptEvent({
        kind: 'prompt',
        conversation,
        paneKey,
        prompt: wirePrompt(event.prompt),
        ...(event.answered || event.closed
          ? {
              answered: true,
              ...(event.closed && cloudFeatures.has(CONNECTOR_CLOUD_PROMPTS_CLOSED_FEATURE)
                ? { closed: true }
                : {}),
              ...(event.answered && event.answeredWith ? { answeredWith: event.answeredWith } : {})
            }
          : {})
      })
    case 'turn-started':
      return {
        kind: 'turn-started',
        conversation,
        paneKey,
        at: event.at,
        ...(event.deliveryId ? { deliveryId: event.deliveryId } : {})
      }
    case 'turn-ended':
      // Without its start the cloud cannot place the turn; the next snapshot marks it unverifiable.
      return event.turnId === null
        ? null
        : {
            kind: 'turn-ended',
            conversation,
            paneKey,
            turnId: event.turnId,
            at: event.at,
            stopReason: event.stopReason,
            ...(event.lastAssistantMessage
              ? {
                  // Kept whole to the long cap: what goes is cut to the cloud it goes to.
                  lastAssistantMessage: capAnswer(
                    isSlackConversation(conversation)
                      ? redactLocalPaths(event.lastAssistantMessage)
                      : event.lastAssistantMessage,
                    CONNECTOR_LONG_ANSWER_BYTES
                  )
                }
              : {}),
            ...(event.origin ? { origin: event.origin } : {}),
            ...(event.failure ? { failure: event.failure } : {}),
            ...(event.links?.length ? { links: event.links } : {}),
            // A cloud without the mirror would read the reply as withheld anyway; it never gets the flag.
            ...(event.mirror && cloudFeatures.has(SLACK_MIRROR_FEATURE) ? { mirror: true } : {}),
            // Any deployed cloud honours it, whatever its hello lists.
            ...(event.stateOnly ? { stateOnly: true } : {}),
            // A cloud without the paused line would read it as nothing; only one that lists it.
            ...(event.resumes && cloudFeatures.has(CONNECTOR_REPLIES_PAUSED_FEATURE)
              ? { resumes: true }
              : {}),
            ...(event.turnFor ? { turnFor: event.turnFor } : {}),
            ...(event.answerDeliveryId ? { answerDeliveryId: event.answerDeliveryId } : {})
          }
    case 'workers':
      if (cloudFeatures.has(CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE)) {
        return {
          kind: 'workers',
          conversation,
          paneKey,
          running: event.running,
          open: event.open,
          active: event.active,
          tasks: event.tasks
        }
      }
      return cloudFeatures.has('workers' satisfies ConnectorCloudFeature)
        ? { kind: 'workers', conversation, paneKey, running: event.running }
        : null
    case 'activity':
      return cloudFeatures.has(CONNECTOR_CLOUD_TURN_ACTIVITY_FEATURE)
        ? {
            kind: 'activity',
            conversation,
            paneKey,
            turnId: event.turnId,
            ...(event.text === undefined ? {} : { text: event.text }),
            ...(event.steps?.length ? { steps: event.steps } : {})
          }
        : null
  }
}

/** An answer's words as this cloud takes them: within the older cap, said to be cut, for one that
 *  doesn't list `answers.long`. */
export function answerTextFor(text: string, cloudFeatures: ReadonlySet<string>): string {
  const shown = openFoldedQuotes(text)
  return cloudFeatures.has(CONNECTOR_CLOUD_LONG_ANSWERS_FEATURE)
    ? shown
    : capAnswer(shown, CONNECTOR_CLIENT_LIMITS.maxLastAssistantMessageBytes)
}

/**
 * An event as this cloud takes its answer. Read as each batch goes, since an answer waits across
 * hellos and the cloud it finally reaches may not be the one it was written for.
 */
export function answerFor(
  event: ConnectorEvent,
  cloudFeatures: ReadonlySet<string>
): ConnectorEvent {
  // One already within the cap goes as the same object: what binds to a sent event still finds it.
  if (event.kind === 'turn-ended' && event.lastAssistantMessage !== undefined) {
    // Again here: a turn end saved to disk before it was scrubbed is sent from there.
    const said = isSlackConversation(event.conversation)
      ? redactLocalPaths(event.lastAssistantMessage)
      : event.lastAssistantMessage
    const lastAssistantMessage = answerTextFor(said, cloudFeatures)
    return lastAssistantMessage === event.lastAssistantMessage
      ? event
      : { ...event, lastAssistantMessage }
  }
  // Written for a cloud that took it, sent to one rolled back past it: told by its own Stopped.
  if (
    event.kind === 'reply' &&
    event.outcome === 'stop_covered' &&
    !cloudFeatures.has(CONNECTOR_REPLIES_STOP_COVERED_FEATURE)
  ) {
    return { ...event, outcome: 'withdrawn' }
  }
  if (event.kind === 'reply' && event.prose !== undefined) {
    const said = isSlackConversation(event.conversation)
      ? redactLocalPaths(event.prose)
      : event.prose
    const prose = answerTextFor(said, cloudFeatures)
    return prose === event.prose ? event : { ...event, prose }
  }
  return event
}

/** Unique Slack externalIds whose reply or turn-end settled in `events`. */
export const settledSlackExternalIds = (events: readonly ConnectorEvent[]): string[] => [
  ...new Set(
    events
      .filter(
        (e): e is Extract<ConnectorEvent, { kind: 'reply' | 'turn-ended' }> =>
          (e.kind === 'reply' || e.kind === 'turn-ended') && e.conversation.source === 'slack'
      )
      .map((e) => e.conversation.externalId)
  )
]

/** Whether `event` is a reply or turn-end belonging to `conversation`. */
export const isReplyOrTurnEndFor = (
  event: ConnectorEvent,
  conversation: { source: string; externalId: string }
): boolean =>
  (event.kind === 'reply' || event.kind === 'turn-ended') &&
  event.conversation.source === conversation.source &&
  event.conversation.externalId === conversation.externalId

const MAX_SENT_PENDING = 2_000

/** Records accepted reply delivery ids, commits `journal.sent()`, and retries on failure or null journal. */
export async function flushPendingSentReplies(
  account: string,
  ids: readonly string[],
  sentPending: Set<string>,
  journal: { sent(keys: readonly { account: string; deliveryId: string }[]): Promise<void> } | null,
  retired: () => boolean,
  retry: () => void
): Promise<void> {
  for (const id of ids) {
    sentPending.add(id)
    if (sentPending.size > MAX_SENT_PENDING) {
      sentPending.delete(sentPending.values().next().value ?? '')
    }
  }
  if (retired() || sentPending.size === 0) {
    return
  }
  if (!journal) {
    return retry()
  }
  const pending = [...sentPending]
  try {
    await journal.sent(pending.map((deliveryId) => ({ account, deliveryId })))
    pending.forEach((id) => sentPending.delete(id))
  } catch (error: unknown) {
    console.warn('[connector] could not mark replies sent', error)
    retry()
  }
}
