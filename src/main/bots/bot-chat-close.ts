// Closes one of a bot's side chats on request: stops its agent, retires its tab, keeps its history.
import type { Bot } from '../../shared/bot-types'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomeRoots } from '../../shared/bots/bot-home-of'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botChatMailReach } from '../runtime/rpc/methods/bots-chat-reach'
import type { StructuredAgentSessionCloseWork } from '../native-chat/agent-session-wire/termination/structured-agent-session-close-work'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

export type BotChatCloseRefusal =
  | 'not-found'
  | 'already-closed'
  | 'home'
  | 'self'
  | 'working'
  | 'failed'

export type BotChatCloseOutcome =
  | { ok: true; title: string | null }
  | { ok: false; why: BotChatCloseRefusal; message: string }

const refused = (why: BotChatCloseRefusal, message: string): BotChatCloseOutcome => ({
  ok: false,
  why,
  message
})

/** Closes the bot's chat `chatId`; a chat working a turn closes only with `force`, and never the
 *  Home Chat or the chat asking, whose own turn the close would cut. */
export async function closeBotChat(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  chatId: string,
  options: { callerSessionId?: string; force?: boolean }
): Promise<BotChatCloseOutcome> {
  const reach = await botChatMailReach(runtime, bot, chatId)
  if (reach.kind === 'closed') {
    return refused('already-closed', 'That chat is already closed.')
  }
  const store = readAgentSessionRecordStore()
  if (reach.kind !== 'reachable' || !store || !isOrcaSessionId(chatId)) {
    return refused('not-found', 'The bot has no open chat with that id.')
  }
  const rootOf = createCanonicalOrcaSessionResolver(store)
  const rootOfChat = (id: string) => (isOrcaSessionId(id) ? rootOf(id) : id)
  const { callerSessionId } = options
  if (callerSessionId && isOrcaSessionId(callerSessionId) && rootOf(callerSessionId) === chatId) {
    return refused('self', 'A chat cannot close itself; it closes when its work is done.')
  }
  if (
    botHomeRoots(bot, rootOfChat).has(chatId) ||
    isBotGroupMemberSession(chatId) ||
    isBotGroupMemberSession(reach.sessionId)
  ) {
    return refused('home', 'A Home Chat or a group chat cannot be closed this way.')
  }
  let refusedState: StructuredAgentSessionCloseWork['state'] | undefined
  const outcome = await closeStructuredAgentSessionChild(reach.sessionId, {
    runtime,
    closesHeldTab: true,
    ...(options.force
      ? {}
      : {
          admitClose: (work) => {
            if (work.state !== 'idle') {
              refusedState = work.state
            }
            return work.state === 'idle'
          }
        })
  })
  if (outcome.stopped) {
    return { ok: true, title: reach.title }
  }
  // Only observed busy work is "working"; unknown work or a failed stop keeps its own reason.
  return refusedState === 'busy' && !options.force
    ? refused('working', 'That chat is working a turn; pass --force to stop it anyway.')
    : refused('failed', outcome.reason ?? 'Orca could not stop that chat.')
}
