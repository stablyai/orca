// Scoped-source validation, cloud response filtering, and local desktop delivery for `connector.act`.
import type { Bot } from '../../../../shared/bot-types'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse,
  ConnectorActionVerb
} from '../../../../shared/connector-action-contract'
import { isRefOf } from '../../../../shared/connector-place-names'
import {
  isLocalChatAppSource,
  refSourceOf,
  wrongSourceRefusal
} from '../../../../shared/connectors/chat-app-registry'
import {
  CONNECTOR_SOURCE_NAMES,
  type ConnectorSource
} from '../../../../shared/connectors/external-conversation-link'
import type { BotActingTurn } from '../../../bots/bot-request-asker'
import { botTurnFor } from '../../../bots/bot-turn-for'
import { chatPaneKey } from '../../../external-conversations/external-conversation-chat'
import { getLocalChatActions, runLocalChatAction } from '../../../local-connectors/chat-actions'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import type { RpcContext } from '../core'
import { ConnectorActError } from './connector-act-error'
import { noteBotRequestPost } from './orchestration/messaging/bot-request-outcome'

/** Refuses any ref or --workspace belonging to a different app before dispatching. */
export function enforceScopedSource(
  source: ConnectorSource | undefined,
  ref: string | undefined,
  workspace: string | undefined
): void {
  if (source) {
    const refusal = wrongSourceRefusal(source, ref) ?? wrongSourceRefusal(source, workspace)
    if (refusal !== null) {
      throw new ConnectorActError('wrong_source', refusal)
    }
    return
  }
  const refSource = ref ? refSourceOf(ref) : null
  const workspaceSource = workspace ? refSourceOf(workspace) : null
  if (refSource && workspaceSource && refSource !== workspaceSource) {
    throw new ConnectorActError('wrong_source', wrongSourceRefusal(refSource, workspace)!)
  }
}

/** Strips cross-app refs from a scoped cloud response and refuses mismatched resolved targets. */
export function scopeCloudResponse(
  source: ConnectorSource | undefined,
  value: ConnectorActionResponse
): ConnectorActionResponse {
  if (!source || !value.ok) {
    return value
  }
  const target = value.result.target
  if (target && typeof target === 'object' && 'ref' in target && typeof target.ref === 'string') {
    const refusal = wrongSourceRefusal(source, target.ref)
    if (refusal !== null) {
      return { ok: false, refusal: 'wrong_source', message: refusal }
    }
  }
  if (!Array.isArray(value.result.matches)) {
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
  turn?: BotActingTurn
): Promise<ConnectorActionResponse | null> {
  const effectiveSource: ConnectorSource | null =
    input.source ??
    (input.ref ? refSourceOf(input.ref) : null) ??
    (input.args.workspace ? refSourceOf(input.args.workspace) : null)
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
  const { runtime } = context
  const signal = context.signal ?? new AbortController().signal
  const target =
    runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(input.sessionId)) ?? null
  const actsFor = await botTurnFor(
    runtime,
    input.sessionId,
    { verifiedSessionId: sessionCallerOf(context.orchestrationCaller)?.sessionId },
    turn
  )
  const turnFor =
    input.verb === 'post' ||
    input.verb === 'reply' ||
    input.verb === 'attach' ||
    actsFor === 'owner'
      ? actsFor
      : undefined
  const answer = await runLocalChatAction(
    adapter,
    { verb: input.verb, ref: input.ref, args: input.args },
    {
      bot: input.bot,
      sessionId: input.sessionId,
      runtime,
      wakingTarget: target,
      actsFor: turnFor,
      signal
    }
  )
  if (input.verb === 'post' && answer.ok) {
    await noteBotRequestPost(runtime, input.sessionId, input.ref).catch((error: unknown) =>
      console.warn('[bots] could not note a post for a bot request', error)
    )
  }
  return answer
}
