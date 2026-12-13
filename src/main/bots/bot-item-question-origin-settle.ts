// Editing an item's posted Slack question in place once the ask settles in Orca.
import {
  CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE,
  type ConnectorCloudFeature
} from '../../shared/connectors/connector-cloud-contract'
import { slackActionArgs } from '../connector-cloud/connector-slack-text'
import {
  botItemQuestionSettledText,
  type BotItemQuestionOriginResolution
} from './bot-item-question-origin-card'
import type { BotItemQuestionOriginDeps, PostedOriginAsk } from './bot-item-question-origin-post'

export async function editPostedOriginAsk(
  deps: Pick<BotItemQuestionOriginDeps, 'act' | 'cloudFeatures' | 'signedOut'>,
  posted: PostedOriginAsk,
  resolution: BotItemQuestionOriginResolution,
  title = posted.title
): Promise<void> {
  const features = deps.cloudFeatures()
  if (deps.signedOut() || !features?.has('actions' satisfies ConnectorCloudFeature)) {
    return
  }
  const clearChoices = features.has(CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE)
  const text = botItemQuestionSettledText({ number: posted.number, title }, resolution)
  await deps
    .act(
      {
        botId: posted.botId,
        verb: 'edit',
        ref: posted.ref,
        args: slackActionArgs({ text, ...(clearChoices ? { clearChoices: true as const } : {}) })
      },
      () => false
    )
    ?.catch((error: unknown) =>
      console.warn('[bots] could not edit a settled item question in its thread', error)
    )
}

/** Best-effort in-place edit when an open ask that was posted to Slack is answered, re-asked, or
 *  moved out of Needs you in Orca. No-ops immediately when no Slack post was sent for that ask. */
export function settleBotItemQuestionOrigin(
  deps: Pick<BotItemQuestionOriginDeps, 'act' | 'cloudFeatures' | 'signedOut' | 'posted'>,
  uid: string,
  previousQuestionEvent: number | null,
  resolution: BotItemQuestionOriginResolution,
  title?: string
): Promise<void> {
  const posted = deps.posted.get(uid)
  if (!posted || (previousQuestionEvent !== null && posted.askEventId !== previousQuestionEvent)) {
    return Promise.resolve()
  }
  // Remove before editing so concurrent settles or failures never repeat or loop.
  deps.posted.delete(uid)
  return editPostedOriginAsk(deps, posted, resolution, title).catch((error: unknown) =>
    console.warn('[bots] could not settle an item question in its thread', error)
  )
}
