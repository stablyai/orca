import { slackPlaceOfConversation } from '#shared/connectors/slack-place'
import { cloudConversation } from '#shared/connectors/connector-cloud-contract'
import { CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE } from '#shared/connector-cloud-features'
import {
  dispatchLocalConnectorAction,
  enforceScopedSource,
  readsPlace,
  scopeCloudResponse,
  withWhyNotAsThem
} from './connector-act-scope'
import { ConnectorAct } from '#shared/rpc-contract/connectors/connector-params'
import {
  noteSentFiles,
  sendingFile,
  stageSentFile,
  takeStagedFiles,
  type SendingFile
} from '../../../../bots/connectors/bot-note-sent-files'
import { botOfSession } from '../../../../bots/chats/bot-session-tabs'
import {
  LOOK_AROUND_REFUSAL,
  lookAroundConnectorVerbAllowed,
  REPLY_ONLY_REFUSAL
} from '../../../../bots/bot-look-around-policy'
import { keepOffer } from '../../../../bots/connectors/bot-offered-files'
import { postConnectorAction } from '../../../../connector-cloud/connector-actions'
import {
  actionGoesToSlack,
  slackActionArgs
} from '../../../../connector-cloud/connector-slack-text'
import { chatPaneKey } from '../../../../external-conversations/external-conversation-chat'
import { botReplyRefusal } from '../../../../external-conversations/external-conversation-bots'
import type { ReplyTarget } from '../../../../external-conversations/external-conversation-types'
import { defineMethod, type RpcContext } from '../../core'
import type { z } from 'zod'
import type { BotActingTurn } from '../../../../bots/access/bot-request-asker'
import { turnPersonOf, whomReadIsFor } from '../../../../bots/turns/bot-read-for'
import { botTurnFor } from '../../../../bots/turns/bot-turn-for'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { noteBotRequestPost } from '../orchestration/messaging/bot-request-outcome'
import { isRecord } from '#shared/validation/record'
import { noteSlackPost } from '../../../../external-conversations/connector-post-note'
import { connectorPostAttempts } from '../../../../external-conversations/connector-post-attempts'
import {
  observeSlackAction,
  slackActionAcknowledgement
} from '../../../../external-conversations/connector-acknowledgement'
import { orcaSignInServer } from '../../../../bots/hosts/orca-sign-in-server'
import {
  actFailure,
  ConnectorActError,
  localConnectorTextOnly,
  signedOutError
} from './connector-act-error'
import { orcaCloudNeedsSignIn } from '#shared/bots/hosts/host-orca-sign-in'
import {
  requireCloudCapabilities,
  requireStillPostable,
  stillTaken
} from './connector-act-capabilities'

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

type ActRequest = z.infer<typeof ConnectorAct>

/** A look-around run only reads; its tidy-up run only replies. */
function refuseLookAroundRun(
  { lookAround }: RpcContext['runtime']['parts']['bots'],
  callerSessions: readonly string[],
  { verb, args }: ActRequest
): void {
  if (callerSessions.some((id) => lookAround.botOfTidyUp(id))) {
    throw new ConnectorActError('look_around_reads_only', REPLY_ONLY_REFUSAL)
  }
  if (
    callerSessions.some((id) => lookAround.botOfLook(id)) &&
    !lookAroundConnectorVerbAllowed(verb, args)
  ) {
    throw new ConnectorActError('look_around_reads_only', LOOK_AROUND_REFUSAL)
  }
}

function connectedCloud(runtime: RpcContext['runtime'], botName: string) {
  const cloud = runtime.parts.bots.getConnectorCloud()
  const features = cloud?.cloudFeatures()
  const cloudStatus = cloud?.status()
  // Signed out, or a sign-in Orca Cloud refused after its hello (features stay cached): say so, and
  // on a headless server how it signs in, before calling a cloud that would refuse it.
  if (orcaCloudNeedsSignIn(cloudStatus)) {
    throw signedOutError({ server: orcaSignInServer(runtime.parts.host), botName })
  }
  if (!cloud || !features) {
    throw new ConnectorActError(
      'connector_not_connected',
      cloudStatus === 'ok' && cloud?.isIdle()
        ? 'No bot on this host is connected to Slack, Linear, or GitHub yet. Run `orca bot connectors --offer <slack|linear|github>` to link one.'
        : "Orca isn't connected to Orca Cloud: sign in to Orca Cloud and connect a bot to Slack, Linear or GitHub, then try again."
    )
  }
  return { cloud, features }
}

/** Refused outright, by the source or the cloud: nothing reached the thread. An uncertain post may
 *  have, so it stays counted. */
function certainlyNotPosted(answer: Awaited<ReturnType<typeof postConnectorAction>>): boolean {
  return answer.ok
    ? !answer.value.ok && answer.value.refusal !== 'post_uncertain'
    : answer.status !== null && answer.status < 500 && answer.error !== 'post_uncertain'
}

/** Only a post into the thread the chat answers is its own answer; one elsewhere is other work, and
 *  a staged file or scheduled post hasn't posted yet. */
function postsIntoOwnThread({ verb, ref, args }: ActRequest, answersThread: boolean): boolean {
  if (args.upload !== undefined || args.stage === true) {
    return false
  }
  if (verb === 'post' && args.postAt !== undefined) {
    return false
  }
  return verb === 'reply' || ((verb === 'post' || verb === 'attach') && !ref && answersThread)
}

/** Remembers the file behind an upload slot; once Slack took the post, its chat shows them. */
async function noteReplyFiles({ sessionId, args, localPath }: ActRequest, queued: unknown) {
  if (args.postId && args.upload && localPath) {
    await stageSentFile(`${sessionId}:${args.postId}`, localPath, args.upload)
  } else if (args.postId && args.files && !queued) {
    const files = takeStagedFiles(args.files.map((id) => `${sessionId}:${id}`))
    await noteSentFiles(sessionId, { id: args.postId, text: args.text, files })
  }
}

/** The file a slot is asked for, as it is before anybody hears of it. */
const uploadedFile = async ({ args, localPath }: ActRequest): Promise<SendingFile | null> =>
  args.upload && localPath ? await sendingFile(localPath) : null

/** Keeps a file that waits for somebody's yes in Teams; any other is shown in the chat that sent it. */
async function settleReplyFiles(
  request: ActRequest,
  botId: string,
  { offered, queued }: { offered?: unknown; queued?: unknown },
  file: SendingFile | null,
  isVerified: boolean
): Promise<void> {
  const { sessionId, args } = request
  if (typeof offered === 'string' && file && args.upload) {
    const offer = { offerId: offered, botId, sessionId }
    const refusal = await keepOffer(offer, file, args.upload.size)
    if (refusal) {
      throw new ConnectorActError('connector_refused', refusal)
    }
  } else if (isVerified) {
    await noteReplyFiles(request, queued)
  }
}

/** `orca bot reply --choice` in the Telegram chat the bot answers; null for any other reply there. */
async function offerTelegramChoices(
  { sessionId, source, ref, args }: ActRequest,
  runtime: RpcContext['runtime']
): Promise<{ ok: true; result: { place?: string; queued?: true; local?: true } } | null> {
  const { text, choices, postId, ...rest } = args
  const paneKey = chatPaneKey(sessionId)
  const target = runtime.parts.bots.getExternalConversationSeam()?.replyTarget(paneKey)
  const isElsewhere = ref !== undefined || (source !== undefined && source !== 'telegram')
  // Files, a card or anything else beside the buttons is refused, not left out.
  const hasMore = Object.values(rest).some((value) => value !== undefined)
  const isOffer = target?.key.source === 'telegram' && !isElsewhere && !hasMore
  if (!isOffer || !text || !choices || !postId) {
    return null
  }
  const bots = runtime.parts.bots.records.list()
  const refusal = botReplyRefusal(target, bots)
  const bot = bots.find(({ id }) => target.bot?.kind === 'bot' && id === target.bot.botId)
  if (refusal || !bot || target.turnId === null) {
    throw new Error(refusal ?? 'no_current_turn')
  }
  const { sendTelegramChoices } = await import('../../../../telegram/telegram-send-choices')
  const { key, turnId, place } = target
  const reply = { paneKey, replyId: postId, key, text, turnId }
  const { refused, queued } = await sendTelegramChoices(runtime, bot, reply, choices)
  if (refused) {
    throw new ConnectorActError('connector_refused', refused)
  }
  return { ok: true, result: { place, ...(queued ? { queued, local: true } : {}) } }
}

/** `turn`: the chat's running turn when the caller already read it, so it is not read again. */
export async function actAsBot(request: ActRequest, context: RpcContext, turn?: BotActingTurn) {
  const { sessionId, source, verb, ref, args } = request
  const { runtime } = context
  const bot = runtime.parts.bots.records.enabled()
    ? botOfSession(runtime.parts.bots.records, sessionId)
    : null
  if (!bot) {
    throw new ConnectorActError(
      'not_a_bot_session',
      "This isn't a bot's chat. Connector actions act as a bot: run them from a bot's chat or one of its automation runs."
    )
  }
  const verifiedSessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  // The verified caller too: a look-around run may name another chat's session.
  const callerSessions = [sessionId, verifiedSessionId].filter((id) => id !== undefined)
  refuseLookAroundRun(runtime.parts.bots, callerSessions, request)
  const textOnly = verb === 'reply' && localConnectorTextOnly(runtime, chatPaneKey(sessionId))
  if (textOnly) {
    const offered = await offerTelegramChoices(request, runtime)
    if (offered) {
      return offered
    }
    throw textOnly
  }
  const proactiveCard = verb === 'post' && args.card !== undefined
  if (proactiveCard && args.postAt !== undefined) {
    throw new ConnectorActError('connector_invalid_request', 'Cards cannot be scheduled with --at.')
  }
  enforceScopedSource(source, ref, args.workspace, verb)
  const localAnswer = await dispatchLocalConnectorAction(
    { bot, sessionId, source, verb, ref, args },
    context,
    { verifiedSessionId, turn }
  )
  if (localAnswer !== null) {
    return localAnswer
  }
  const { cloud, features } = connectedCloud(runtime, bot.name)
  requireCloudCapabilities(request, features)
  const scopedSource = features.has(CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE) ? source : undefined
  const signal = context.signal ?? new AbortController().signal
  const target = runtime.parts.bots
    .getExternalConversationSeam()
    ?.replyTarget(chatPaneKey(sessionId))
  const conversation = target ? cloudConversation(target.key) : null
  const scheduled = verb === 'post' && args.postAt !== undefined
  const acknowledge = slackActionAcknowledgement(sessionId, target, verb, ref, args)
  const place = verb === 'find' && args.search && !ref ? searchedWorkspace(target) : ref
  // A post (its words, or a file and its comment) shows another Orca bot whom its turn acts for.
  // Any other verb says owner, or that it is for someone else.
  const posts = verb === 'post' || verb === 'reply' || verb === 'attach'
  const { turnFor, person, notAlone } = posts
    ? { turnFor: await botTurnFor(runtime, sessionId, { verifiedSessionId }, turn) }
    : await whomReadIsFor(runtime, bot.id, sessionId, verifiedSessionId, turn)
  const turnPerson = readsPlace(verb, args) ? turnPersonOf(person) : undefined
  requireStillPostable(request, cloud.cloudFeatures())
  const toSlack =
    proactiveCard ||
    (source !== undefined
      ? source === 'slack'
      : actionGoesToSlack({ verb, ref, title: args.title, conversation }))
  const refused = postsIntoOwnThread(request, conversation !== null)
    ? connectorPostAttempts.attempted(chatPaneKey(sessionId), args.postId, target?.key.externalId)
    : () => {}
  const refusedAcknowledgement = signal.aborted ? undefined : await acknowledge?.()
  const observed = refusedAcknowledgement ? observeSlackAction(cloud, signal) : undefined
  const file = await uploadedFile(request)
  const answer = await postConnectorAction(
    observed?.transport ?? cloud,
    {
      botId: bot.id,
      ...(scopedSource ? { source: scopedSource } : {}),
      verb,
      ...(place ? { ref: place } : {}),
      args: toSlack ? slackActionArgs(args) : args,
      ...(conversation ? { conversation } : {}),
      ...(conversation && target?.turnId != null ? { turnId: target.turnId } : {}),
      ...(turnFor ? { turnFor } : {}),
      ...(turnPerson ? { turnPerson } : {})
    },
    signal,
    undefined,
    () => stillTaken(request, cloud.cloudFeatures())
  )
  const certain = certainlyNotPosted(answer)
  if (certain) {
    refused()
  }
  if (!observed?.uncertain() && (certain || (observed && !observed.delivered()))) {
    await refusedAcknowledgement?.()
  }
  if (!answer.ok) {
    throw actFailure(verb, ref, answer, {
      server: orcaSignInServer(runtime.parts.host),
      botName: bot.name
    })
  }
  const scoped = withWhyNotAsThem(
    scopeCloudResponse(source, answer.value),
    { source, verb, ref: place, args },
    notAlone,
    conversation !== null
  )
  if (verb === 'read' && scoped.ok && verifiedSessionId === sessionId) {
    await runtime.parts.bots.botItems?.reminders?.readBack(bot.id, sessionId, target, scoped.result)
  }
  if (verb === 'post' && !scheduled && scoped.ok) {
    const { target: sent, queued } = scoped.result
    if (!queued && args.text && isRecord(sent) && typeof sent.ref === 'string') {
      const post = { botId: bot.id, text: args.text, at: Date.now(), from: sessionId }
      await noteSlackPost(sent.ref, post)
    }
    // Before the bot's next command, so a reply right after it knows the answer is already posted.
    await noteBotRequestPost(runtime, sessionId, ref).catch((error: unknown) =>
      console.warn('[bots] could not note a post for a bot request', error)
    )
  }
  if (verb === 'reply' && scoped.ok) {
    await settleReplyFiles(request, bot.id, scoped.result, file, verifiedSessionId === sessionId)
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
  callers: { phone: 'refused', teammate: 'refused' },
  params: ConnectorAct,
  handler: (params, context) => actAsBot(params, context)
})
