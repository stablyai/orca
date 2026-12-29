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
import { readIsForAnother, whomBotTurnIsFor } from '../../../../bots/turns/bot-read-for'
import { botTurnFor, runningTurnOf, sameSession } from '../../../../bots/turns/bot-turn-for'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'
import { ConnectorActError } from './connector-act-error'
import { noteBotRequestPost } from '../orchestration/messaging/bot-request-outcome'

/** Refuses any ref or explicit cross-app --workspace before dispatching; never guesses on bare workspace names. */
export function enforceScopedSource(
  source: ConnectorSource | undefined,
  ref: string | undefined,
  workspace: string | undefined
): void {
  if (source) {
    const refusal =
      wrongSourceRefusal(source, ref) ??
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

/** Whom a local read is for, as Orca Cloud decides for the apps it serves. */
async function localReadIsFor(
  runtime: OrcaRuntimeService,
  { bot, sessionId }: { bot: Bot; sessionId: string },
  { verifiedSessionId, turn: known }: LocalCaller,
  answersConversation: boolean
): Promise<BotRequestAsker> {
  // Another chat's call is for nobody this turn is for.
  const others = verifiedSessionId !== undefined && !sameSession(verifiedSessionId, sessionId)
  const turn = known ?? (await runningTurnOf(runtime, sessionId).catch(() => null))
  if (others || !turn) {
    return { kind: 'unknown', notOwner: true }
  }
  if ((await botTurnFor(runtime, sessionId, { verifiedSessionId }, turn)) === 'owner') {
    return { kind: 'owner' }
  }
  const whom = whomBotTurnIsFor(runtime, bot.id, turn)
  if (whom.kind === 'person') {
    return whom
  }
  if (await readIsForAnother(runtime, bot.id, sessionId, verifiedSessionId, turn)) {
    return { kind: 'unknown', notOwner: true }
  }
  // Nobody named: the owner's where it answers no conversation, or one on record as the owner's.
  return !answersConversation || actsForOwner((turn.goesOn ?? turn).askers)
    ? { kind: 'owner' }
    : whom
}

/** Dispatches a local desktop connector action without requiring Orca Cloud, or returns null for cloud sources. */
export async function dispatchLocalConnectorAction(
  input: {
    bot: Bot
    sessionId: string
    source: ConnectorSource | undefined
    verb: ConnectorActionVerb
    ref: string | undefined
    args: ConnectorActionArgs
  },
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
  const answer = await adapter.act(
    { verb: input.verb, ref: input.ref, args },
    {
      bot: input.bot,
      runtime,
      wakingTarget: target,
      readIsFor: () => localReadIsFor(runtime, input, caller, target !== null),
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
  return answer
}
