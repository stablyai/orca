// Changes only a person makes, which they may also ask an agent for in chat. No proof is a no.
import type { Bot } from '#shared/bot-types'
import { botShareJoined } from '#shared/bots/sharing/bot-team-shares'
import type { BotActingTurn } from '../../../../../bots/access/bot-request-asker'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { getActiveRpcAgentSessionId } from '../../../callers/active-call'
import { botUpdateChangeOriginOf } from '../../../callers/rpc-change-origin'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { itemsWriter } from '../items/items-caller'
import { readBotWriteTurn } from './write-turn'

type SharedBot = Pick<Bot, 'shares'> | null

/** Whether people typed the whole turn in Orca, each the owner or, for `shared`, a teammate who joined it. */
export function turnAskedByOwner(
  turn: Pick<BotActingTurn, 'typedByPerson' | 'askedBy'>,
  shared: SharedBot
): boolean {
  return (
    turn.typedByPerson === true &&
    turn.askedBy.every(
      (asker) =>
        asker.kind === 'owner' ||
        (asker.kind === 'person' &&
          asker.source === 'orca' &&
          shared?.shares?.some(
            (share) =>
              share.kind === 'account' && share.accountId === asker.userId && botShareJoined(share)
          ) === true)
    )
  )
}

/** Passes a person's Orca, the owner's terminal with no agent in it, and an agent's own chat while
 *  `turnAskedByOwner`. */
export async function ownersRequestOnly(
  context: RpcContext,
  refusal: string,
  { botToken, shared = null }: { botToken?: string; shared?: SharedBot } = {}
): Promise<void> {
  if (!isAgentRpcCaller(context.caller) && context.plugin === undefined) {
    return
  }
  const inChat =
    botToken ??
    context.orchestrationCompatibilityEvidence?.agentSessionId ??
    getActiveRpcAgentSessionId()
  const asked = inChat
    ? await askedInChat(context, botToken, shared)
    : await fromOwnersTerminal(context)
  if (!asked) {
    throw new InvalidArgumentError(refusal)
  }
}

async function askedInChat(
  context: RpcContext,
  botToken: string | undefined,
  shared: SharedBot
): Promise<boolean> {
  const { by } = botUpdateChangeOriginOf(context, { botToken })
  if (by?.kind !== 'bot' || !by.sessionId || !isOwnChat(context, by.sessionId)) {
    return false
  }
  const asking = await readBotWriteTurn(context.runtime, by.sessionId, undefined)
  return asking !== null && turnAskedByOwner(asking.turn, shared)
}

/** False for a worker and a background run, whose first message is Orca's. */
function isOwnChat(context: RpcContext, sessionId: string): boolean {
  try {
    itemsWriter(sessionId, context)
    return true
  } catch (error) {
    if (error instanceof BotItemError) {
      return false
    }
    throw error
  }
}

/** A terminal in Orca names itself, so a worker's or any agent's is told from the owner's shell. */
async function fromOwnersTerminal(context: RpcContext): Promise<boolean> {
  const { runtime, caller, pairedDeviceId, plugin } = context
  if (
    caller?.kind !== 'local-cli' ||
    pairedDeviceId !== undefined ||
    plugin !== undefined ||
    botShareScopeOf(context)
  ) {
    return false
  }
  const evidence = context.orchestrationCompatibilityEvidence ?? {}
  const { terminalHandle = '', paneKey } = evidence
  // Orca started an agent there; it holds this before Orca sees the agent run.
  if (evidence.launchToken) {
    return false
  }
  if (!terminalHandle && !paneKey) {
    return true
  }
  const { records, agents } = runtime.parts
  // A restart gives the pane a new handle; its shell keeps the old one.
  const handle = (paneKey && records.getTerminalHandleForPaneKey(paneKey)) || terminalHandle
  return (
    !records.teammateOfTerminalHandle(handle) &&
    !runtime
      .getOrchestrationDb()
      .dispatchLookup.getActiveDispatchForTerminal(terminalHandle, paneKey) &&
    !(await agents.isTerminalRunningAgent(handle))
  )
}
