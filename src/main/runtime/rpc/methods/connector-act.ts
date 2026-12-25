import { slackPlaceOfConversation } from '../../../../shared/connectors/slack-place'
import {
  cloudConversation,
  type ConnectorCloudFeature
} from '../../../../shared/connectors/connector-cloud-contract'
import {
  CONNECTOR_CLOUD_POST_SCHEDULE_FEATURE,
  CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE,
  CONNECTOR_CLOUD_SLACK_TOOLS_FEATURE
} from '../../../../shared/connector-cloud-features'
import { isChatAppSource } from '../../../../shared/connectors/chat-app-registry'
import { CONNECTOR_SOURCE_NAMES } from '../../../../shared/connectors/external-conversation-link'
import {
  dispatchLocalConnectorAction,
  enforceScopedSource,
  scopeCloudResponse
} from './connector-act-scope'
import { ConnectorAct } from '../../../../shared/rpc-contract/connectors/connector-params'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import {
  LOOK_AROUND_REFUSAL,
  lookAroundConnectorVerbAllowed,
  REPLY_ONLY_REFUSAL
} from '../../../bots/bot-look-around-policy'
import { postConnectorAction } from '../../../connector-cloud/connector-actions'
import { actionGoesToSlack, slackActionArgs } from '../../../connector-cloud/connector-slack-text'
import { chatPaneKey } from '../../../external-conversations/external-conversation-chat'
import type { ReplyTarget } from '../../../external-conversations/external-conversation-types'
import { defineMethod, type RpcContext } from '../core'
import type { z } from 'zod'
import type { BotActingTurn } from '../../../bots/access/bot-request-asker'
import { botTurnFor } from '../../../bots/turns/bot-turn-for'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { noteBotRequestPost } from './orchestration/messaging/bot-request-outcome'
import { connectorPostAttempts } from '../../../external-conversations/connector-post-attempts'
import {
  observeSlackAction,
  slackActionAcknowledgement
} from '../../../external-conversations/connector-acknowledgement'
import { orcaSignInServer } from '../../../bots/hosts/orca-sign-in-server'
import {
  actFailure,
  ConnectorActError,
  localConnectorTextOnly,
  requireCardCapability,
  requireChoicesCapability,
  signedOutError
} from './connector-act-error'
import { orcaCloudNeedsSignIn } from '../../../../shared/bots/hosts/host-orca-sign-in'

export { actFailure, ConnectorActError } from './connector-act-error'

/** `slack find --search` with no place searches the Slack workspace of the conversation the run
 *  answers; elsewhere the bot names one. */
function searchedWorkspace(target: ReplyTarget | null | undefined): string {
  const workspace =
    target && slackPlaceOfConversation({ ...target.key, slackPlace: target.slackPlace })?.teamId
  if (!workspace) {
    throw new ConnectorActError(
      'connector_invalid_request',
      "Name the Slack workspace to search: `orca slack find --search '<words>' --workspace <name>` (`orca bot connectors` lists them)."
    )
  }
  return `slack:${workspace}:workspace`
}

/** `turn`: the chat's running turn when the caller already read it, so it is not read again. */
export async function actAsBot(
  { sessionId, source, verb, ref, args }: z.infer<typeof ConnectorAct>,
  context: RpcContext,
  turn?: BotActingTurn
) {
  const { runtime } = context
  const bot = runtime.bots.enabled() ? botOfSession(runtime.bots, sessionId) : null
  if (!bot) {
    throw new ConnectorActError(
      'not_a_bot_session',
      "This isn't a bot's chat. Connector actions act as a bot: run them from a bot's chat or one of its automation runs."
    )
  }
  const textOnly = verb === 'reply' && localConnectorTextOnly(runtime, chatPaneKey(sessionId))
  if (textOnly) {
    throw textOnly
  }
  const verifiedSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  // The verified caller too: a look-around run may name another chat's session.
  const callerSessions = [sessionId, verifiedSessionId].filter((id) => id !== undefined)
  if (callerSessions.some((id) => runtime.lookAround.botOfTidyUp(id))) {
    throw new ConnectorActError('look_around_reads_only', REPLY_ONLY_REFUSAL)
  }
  if (
    callerSessions.some((id) => runtime.lookAround.botOfLook(id)) &&
    !lookAroundConnectorVerbAllowed(verb, args)
  ) {
    throw new ConnectorActError('look_around_reads_only', LOOK_AROUND_REFUSAL)
  }
  const proactiveCard = verb === 'post' && args.card !== undefined
  if (proactiveCard && args.postAt !== undefined) {
    throw new ConnectorActError('connector_invalid_request', 'Cards cannot be scheduled with --at.')
  }
  enforceScopedSource(source, ref, args.workspace)
  const localAnswer = await dispatchLocalConnectorAction(
    { bot, sessionId, source, verb, ref, args },
    context
  )
  if (localAnswer !== null) {
    return localAnswer
  }
  const cloud = runtime.getConnectorCloud()
  const features = cloud?.cloudFeatures()
  const cloudStatus = cloud?.status()
  // Signed out, or a sign-in Orca Cloud refused after its hello (features stay cached): say so, and
  // on a headless server how it signs in, before calling a cloud that would refuse it.
  if (orcaCloudNeedsSignIn(cloudStatus)) {
    throw signedOutError({ server: orcaSignInServer(runtime), botName: bot.name })
  }
  if (!cloud || !features) {
    throw new ConnectorActError(
      'connector_not_connected',
      cloudStatus === 'ok' && cloud?.isIdle()
        ? 'No bot on this host is connected to Slack, Linear, or GitHub yet. Run `orca bot connectors --offer <slack|linear|github>` to link one.'
        : "Orca isn't connected to Orca Cloud: sign in to Orca Cloud and connect a bot to Slack, Linear or GitHub, then try again."
    )
  }
  if (!features.has('actions' satisfies ConnectorCloudFeature)) {
    throw new ConnectorActError(
      'cloud_lacks_actions',
      "Orca Cloud doesn't take connector actions yet. Update Orca and try again later."
    )
  }
  const cloudSupportsScopedSource = features.has(CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE)
  if (source && source !== 'slack' && isChatAppSource(source) && !cloudSupportsScopedSource) {
    throw new ConnectorActError(
      'cloud_lacks_actions',
      `Orca Cloud doesn't support scoped ${CONNECTOR_SOURCE_NAMES[source]} actions yet. Nothing sent. Update Orca and try again later.`
    )
  }
  if (verb === 'places' && !features.has('places' satisfies ConnectorCloudFeature)) {
    throw new ConnectorActError(
      'cloud_lacks_places',
      "Orca Cloud can't list the bot's workspaces yet. Update Orca, and find Slack channels with `orca slack find <name|link>`."
    )
  }
  // A titled post is an issue; a canvas or a list is titled too, and needs only Slack's verbs.
  if (verb === 'post' && args.title && !features.has('create' satisfies ConnectorCloudFeature)) {
    throw new ConnectorActError(
      'cloud_lacks_create',
      "Orca Cloud can't make issues yet. Say what the issue should be instead, and try again after Orca Cloud updates."
    )
  }
  if (verb === 'set' && !features.has('set' satisfies ConnectorCloudFeature)) {
    throw new ConnectorActError(
      'cloud_lacks_set',
      "Orca Cloud can't change issues yet. Say what should change instead, and try again after Orca Cloud updates."
    )
  }
  if (args.search && !features.has('find.search' satisfies ConnectorCloudFeature)) {
    throw new ConnectorActError(
      'cloud_lacks_search',
      "Orca Cloud can't search yet. Find a channel by its name or link with `orca slack find`."
    )
  }
  if (
    (verb === 'pin' || verb === 'canvas' || verb === 'list' || verb === 'scheduled') &&
    !features.has(CONNECTOR_CLOUD_SLACK_TOOLS_FEATURE)
  ) {
    throw new ConnectorActError(
      'cloud_lacks_slack_tools',
      "Orca Cloud can't do that in Slack yet; nothing was changed. Try again after Orca Cloud updates."
    )
  }
  if (args.postAt && !features.has(CONNECTOR_CLOUD_POST_SCHEDULE_FEATURE)) {
    throw new ConnectorActError(
      'cloud_lacks_schedule',
      "Orca Cloud can't post later yet; nothing was scheduled. Post it now, or try again after Orca Cloud updates."
    )
  }
  if ((args.stage || args.files) && !features.has('reply.files' satisfies ConnectorCloudFeature)) {
    throw new ConnectorActError(
      'cloud_lacks_reply_files',
      "Orca Cloud can't post several files in one reply yet; each file goes as its own message."
    )
  }
  // An older cloud refuses the field outright; this says what to do instead.
  requireChoicesCapability(args, features)
  if (args.card) {
    requireCardCapability(proactiveCard, features)
  }
  // A file's bytes go straight between the CLI and the source; an older cloud took them inline.
  if (
    (args.upload || args.stream || (verb === 'attach' && args.files)) &&
    !features.has('files.direct' satisfies ConnectorCloudFeature)
  ) {
    throw new ConnectorActError(
      'cloud_lacks_direct_files',
      "Orca Cloud can't take files from this version of Orca yet; nothing was sent. Try again after Orca Cloud updates."
    )
  }
  const signal = context.signal ?? new AbortController().signal
  const target = runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(sessionId))
  const conversation = target ? cloudConversation(target.key) : null
  const staging = args.upload !== undefined || args.stage === true
  const scheduled = verb === 'post' && args.postAt !== undefined
  const acknowledge = slackActionAcknowledgement(sessionId, target, verb, ref, args)
  const place = verb === 'find' && args.search && !ref ? searchedWorkspace(target) : ref
  const actsFor = await botTurnFor(runtime, sessionId, { verifiedSessionId }, turn)
  // A post (its words, or a file and its comment) shows another Orca bot whom its turn acts for.
  // Any other verb says only owner: the cloud believes a host's other answer over its own record.
  const turnFor =
    verb === 'post' || verb === 'reply' || verb === 'attach' || actsFor === 'owner'
      ? actsFor
      : undefined
  // Asked again here, after the awaits above: a post for later must never go to a cloud that
  // has stopped saying it schedules.
  if (args.postAt && !cloud.cloudFeatures()?.has(CONNECTOR_CLOUD_POST_SCHEDULE_FEATURE)) {
    throw new ConnectorActError(
      'cloud_lacks_schedule',
      "Orca Cloud can't post later yet; nothing was scheduled. Post it now, or try again after Orca Cloud updates."
    )
  }
  if (args.card) {
    requireCardCapability(proactiveCard, cloud.cloudFeatures())
  }
  const toSlack =
    proactiveCard ||
    (source !== undefined
      ? source === 'slack'
      : actionGoesToSlack({ verb, ref, title: args.title, conversation }))
  // Only a post into the thread the chat answers is its own answer; one elsewhere is other work,
  // and a staged file or scheduled post hasn't posted yet.
  const intoThread =
    !staging &&
    !scheduled &&
    (verb === 'reply' || ((verb === 'post' || verb === 'attach') && !ref && conversation !== null))
  const refused = intoThread
    ? connectorPostAttempts.attempted(chatPaneKey(sessionId), args.postId, target?.key.externalId)
    : () => {}
  const refusedAcknowledgement = signal.aborted ? undefined : await acknowledge?.()
  const observed = refusedAcknowledgement ? observeSlackAction(cloud, signal) : undefined
  const answer = await postConnectorAction(
    observed?.transport ?? cloud,
    {
      botId: bot.id,
      ...(source && cloudSupportsScopedSource ? { source } : {}),
      verb,
      ...(place ? { ref: place } : {}),
      args: toSlack ? slackActionArgs(args) : args,
      ...(conversation ? { conversation } : {}),
      ...(conversation && target?.turnId != null ? { turnId: target.turnId } : {}),
      ...(turnFor ? { turnFor } : {})
    },
    signal
  )
  // Refused outright, by the source or the cloud: nothing reached the thread. An uncertain post
  // may have, so it stays counted.
  const certain = answer.ok
    ? !answer.value.ok && answer.value.refusal !== 'post_uncertain'
    : answer.status !== null && answer.status < 500 && answer.error !== 'post_uncertain'
  if (certain) {
    refused()
  }
  if (!observed?.uncertain() && (certain || (observed && !observed.delivered()))) {
    await refusedAcknowledgement?.()
  }
  if (!answer.ok) {
    throw actFailure(verb, ref, answer, {
      server: orcaSignInServer(runtime),
      botName: bot.name
    })
  }
  const scoped = scopeCloudResponse(source, answer.value)
  if (verb === 'post' && !scheduled && scoped.ok) {
    // Before the bot's next command, so a reply right after it knows the answer is already posted.
    await noteBotRequestPost(runtime, sessionId, ref).catch((error: unknown) =>
      console.warn('[bots] could not note a post for a bot request', error)
    )
  }
  // A reply lands in the conversation that woke the run, which the bot names as Orca does.
  return verb === 'reply' && scoped.ok && target
    ? { ...scoped, result: { ...scoped.result, place: target.place } }
    : scoped
}

// `orca slack ...`, `orca bot connectors` and `orca bot reply --react`: the calling chat names its bot; the cloud acts as it.
export const CONNECTOR_ACT_METHOD = defineMethod({
  name: 'connector.act',
  permission: 'workspace',
  share: 'not-shared',
  params: ConnectorAct,
  handler: (params, context) => actAsBot(params, context)
})
