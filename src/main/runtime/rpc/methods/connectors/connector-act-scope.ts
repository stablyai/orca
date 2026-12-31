// Scoped-source validation, cloud find-match filtering, and local desktop delivery for `connector.act`.
import type { Bot } from '#shared/bot-types'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse,
  ConnectorActionVerb
} from '#shared/connector-action-contract'
import { isRefOf } from '#shared/connector-place-names'
import {
  explicitRefSourceOf,
  isChatAppSource,
  isLocalChatAppSource,
  refSourceOf,
  wrongSourceRefusal
} from '#shared/connectors/chat-app-registry'
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '#shared/connectors/external-conversation-link'
import { chatPaneKey } from '../../../../external-conversations/external-conversation-chat'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { getLocalChatActions } from '../../../../local-connectors/chat-actions'
import { actsForOwner, type BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { BotActingTurn } from '../../../../bots/access/bot-request-asker'
import { whomReadIsFor, whyNotAsThem } from '../../../../bots/turns/bot-read-for'
import { sameSession } from '../../../../bots/turns/bot-turn-for'
import type { RpcContext } from '../../core'
import { ConnectorActError } from './connector-act-error'
import { noteBotRequestPost } from '../orchestration/messaging/bot-request-outcome'

/** Refuses any ref or explicit cross-app --workspace before dispatching; never guesses on bare workspace names,
 *  nor on what `find` looks for: a channel may be called ENG-42. */
export function enforceScopedSource(
  source: ConnectorSource | undefined,
  ref: string | undefined,
  workspace: string | undefined,
  verb: ConnectorActionVerb
): void {
  if (source) {
    const refusal =
      wrongSourceRefusal(source, ref, { explicitOnly: verb === 'find' }) ??
      wrongSourceRefusal(source, workspace, { explicitOnly: true })
    if (refusal !== null) {
      throw new ConnectorActError(refusal.code, refusal.message)
    }
    return
  }
  const refSource = ref ? refSourceOf(ref) : null
  const workspaceSource = workspace ? explicitRefSourceOf(workspace) : null
  if (refSource && workspaceSource && refSource !== workspaceSource) {
    const refusal = wrongSourceRefusal(refSource, workspace, { explicitOnly: true })!
    throw new ConnectorActError(refusal.code, refusal.message)
  }
}

/** Filters cross-app refs from scoped `find` matches without ever refusing a completed write. */
export function scopeCloudResponse(
  source: ConnectorSource | undefined,
  value: ConnectorActionResponse
): ConnectorActionResponse {
  if (!source || !value.ok || !Array.isArray(value.result.matches)) {
    return value
  }
  return {
    ...value,
    result: {
      ...value.result,
      matches: value.result.matches.filter(
        (match): boolean =>
          Boolean(match) &&
          typeof match === 'object' &&
          'ref' in match &&
          typeof match.ref === 'string' &&
          isRefOf(source, match.ref)
      )
    }
  }
}

/** The chat Orca verified the action came from, and its running turn when already read. */
type LocalCaller = { verifiedSessionId: string | undefined; turn?: BotActingTurn }

type ReadIsFor = Awaited<ReturnType<typeof whomReadIsFor>>

type Asked = {
  source: ConnectorSource | undefined
  verb: ConnectorActionVerb
  ref: string | undefined
  args: ConnectorActionArgs
}

/** Only what reads is made as its person: `check --join` joins the channel. */
export const readsPlace = (verb: ConnectorActionVerb, args: ConnectorActionArgs): boolean =>
  verb === 'read' || verb === 'find' || (verb === 'check' && args.join !== true)

/** A refused read, with why it wasn't made as the person it is for. In a conversation the app's own
 *  record says who asked, so there the refusal is about them. */
export function withWhyNotAsThem(
  answer: ConnectorActionResponse,
  { source, verb, ref, args }: Asked,
  notAlone: ReadIsFor['notAlone'],
  answersConversation: boolean
): ConnectorActionResponse {
  const refused = !answer.ok && answer.refusal === 'not_reachable' && readsPlace(verb, args)
  // Only a chat app reads as the person.
  const app = source ?? (ref ? refSourceOf(ref) : null)
  return refused && notAlone && !answersConversation && app && isChatAppSource(app)
    ? { ...answer, message: `${answer.message} ${whyNotAsThem(notAlone)}` }
    : answer
}

/** Whom a local read is for, as Orca Cloud decides for the apps it serves. */
function localReadIsFor(
  { turnFor, whom, person, turn }: ReadIsFor,
  answersConversation: boolean
): BotRequestAsker {
  // Outside a conversation nothing but the turn's writers says it is theirs.
  if (whom.kind === 'person' && !person && !answersConversation) {
    return { kind: 'unknown', notOwner: true }
  }
  if (turnFor || !turn) {
    return whom
  }
  // Nobody named: the owner's where it answers no conversation, or one on record as the owner's.
  return !answersConversation || actsForOwner((turn.goesOn ?? turn).askers)
    ? { kind: 'owner' }
    : whom
}

/** Dispatches a local desktop connector action without requiring Orca Cloud, or returns null for cloud sources. */
export async function dispatchLocalConnectorAction(
  input: Asked & { bot: Bot; sessionId: string },
  context: RpcContext,
  caller: LocalCaller
): Promise<ConnectorActionResponse | null> {
  const effectiveSource: ConnectorSource | null =
    input.source ??
    (input.ref ? refSourceOf(input.ref) : null) ??
    (input.args.workspace ? explicitRefSourceOf(input.args.workspace) : null)
  if (!effectiveSource || !isLocalChatAppSource(effectiveSource)) {
    return null
  }
  const adapter = getLocalChatActions(effectiveSource)
  if (!adapter) {
    return {
      ok: false,
      refusal: 'unsupported',
      message: `${CONNECTOR_SOURCE_NAMES[effectiveSource]} actions aren't available on this host yet. Nothing sent.`
    }
  }
  if (context.signal?.aborted) {
    return { ok: false, refusal: 'request_aborted', message: 'Request cancelled. Nothing sent.' }
  }
  const { runtime } = context
  const target =
    runtime.parts.bots.getExternalConversationSeam()?.replyTarget(chatPaneKey(input.sessionId)) ??
    null
  const { text } = input.args
  const args = text ? { ...input.args, text: redactPostText(text) } : input.args
  let read: ReadIsFor | undefined
  const answer = await adapter.act(
    { verb: input.verb, ref: input.ref, args },
    {
      bot: input.bot,
      sessionId: input.sessionId,
      runtime,
      wakingTarget: target,
      readIsFor: async () => {
        const { verifiedSessionId, turn } = caller
        read = await whomReadIsFor(runtime, input.bot.id, input.sessionId, verifiedSessionId, turn)
        return localReadIsFor(read, target !== null)
      },
      verified:
        caller.verifiedSessionId !== undefined &&
        sameSession(caller.verifiedSessionId, input.sessionId),
      ...(context.signal ? { signal: context.signal } : {})
    }
  )
  if (input.verb === 'post' && answer.ok) {
    await noteBotRequestPost(runtime, input.sessionId, input.ref).catch((error: unknown) =>
      console.warn('[bots] could not note a post for a bot request', error)
    )
  }
  return withWhyNotAsThem(answer, input, read?.notAlone, target !== null)
}
