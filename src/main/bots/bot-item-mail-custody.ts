import type { Bot } from '../../shared/bot-types'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  runChatClosePublicationClaimed,
  admitRunChatCloseSource
} from '../runtime/agent-session/agent-session-publication-fence'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botChatTakingMailNow } from '../runtime/rpc/methods/bots-chats'
import { botMailSession } from './bot-mail-chat'

type ItemMailCustody = { parked: boolean; sessionId: string } | null

/** A parked item still belongs to its existing chat. A comment can claim there without reviving it. */
export async function botItemMailCustody(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string
): Promise<ItemMailCustody> {
  const closer = runtime.botRunChatCloser
  if (!closer) {
    return { parked: false, sessionId: await botMailSession(runtime, bot, chatId) }
  }
  const admitted = admitRunChatCloseSource(chatId)
  const retirement = await closer.retirementOf(chatId)
  const parked = !admitted || runChatClosePublicationClaimed(chatId)
  const reached = parked ? null : botChatTakingMailNow(runtime, bot, chatId)
  if (reached) {
    return { parked: false, sessionId: reached.sessionId }
  }
  if (parked || retirement !== 'other') {
    const retained = resolveLineageRunningSession(readAgentSessionRecordStore(), chatId)
    return retained.kind === 'here' ? { parked: true, sessionId: retained.sessionId } : null
  }
  return { parked: false, sessionId: await botMailSession(runtime, bot, chatId) }
}
