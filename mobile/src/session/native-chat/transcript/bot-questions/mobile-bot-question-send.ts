// An answer to a bot's question, from its card's buttons or the message box. It names the question, and
// the item is read again first, so words meant for one question never answer another.
import {
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY
} from '../../../../../../src/shared/bot-runtime-capabilities'
import type { BotItemCommentSkill } from '../../../../../../src/shared/bots/items/bot-items'
import { commentOnBotItem } from '../../../../bots/items/bot-item-operations'
import { botItemWriteFailure } from '../../../../bots/items/use-bot-item-moves'
import type { Translate } from '../../../../i18n/mobile-i18n'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useOptionalRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { mobileBotQuestionState } from './mobile-bot-question-state'
import { rereadMobileBotQuestion } from './mobile-bot-question-reads'

export type MobileBotQuestionTarget = { hostKey: string; uid: string; questionId: string }

/** Null where the host can't take an answer by its question: it goes through the item's page. */
export function useMobileBotQuestionSupport(): { requestIds: boolean; skills: boolean } | null {
  const questionIds = useOptionalRouteCapability(BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY)
  const requestIds = useOptionalRouteCapability(BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY)
  const skills = useOptionalRouteCapability(BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY)
  return questionIds ? { requestIds, skills } : null
}

/** What went wrong, or null once the host took it. */
export const mobileBotQuestionRequestId = (questionId: string, once: string): string =>
  `chat-question:${questionId}:${once}`

export async function sendMobileBotQuestionAnswer({
  client,
  target: { hostKey, uid, questionId },
  text,
  skills,
  once,
  again = false,
  now = false,
  requestIds,
  hostName,
  t
}: {
  client: RpcClient | null
  target: MobileBotQuestionTarget
  text: string
  /** Skills picked in the message box, by the file the bot loads. */
  skills?: readonly BotItemCommentSkill[]
  /** A short name for the press, so sent again it is one answer; the host caps a request's id. */
  once: string
  /** The same press went before and wasn't confirmed. */
  again?: boolean
  /** The page may be about to close: the host checks the question, so it isn't read again first. */
  now?: boolean
  requestIds: boolean
  hostName: string
  t: Translate
}): Promise<string | null> {
  if (!client) {
    return t('bots.items.write.offline', '{{host}} is offline.', { host: hostName })
  }
  const requestId = mobileBotQuestionRequestId(questionId, once)
  // A press sent before is one answer only where the host takes its id.
  if (!now || (again && !requestIds)) {
    const fresh = await rereadMobileBotQuestion(client, hostKey, uid, [questionId])
    if (!fresh || fresh === 'gone') {
      return t('chat.question.notSent', 'Couldn’t send your answer. Try again.')
    }
    const state = mobileBotQuestionState(questionId, fresh)
    if (
      again &&
      state.kind === 'answered' &&
      state.answers.some((answer) =>
        requestIds ? answer.requestId === requestId : answer.text === text
      )
    ) {
      // It did arrive; only its reply was lost.
      return null
    }
    if (state.kind !== 'open') {
      return t('chat.question.movedOn', 'This question was already answered.')
    }
  }
  const outcome = await commentOnBotItem(client, uid, text, {
    questionId,
    ...(skills?.length ? { skills } : {}),
    ...(requestIds ? { requestId } : {})
  })
  if (outcome.kind !== 'done') {
    return botItemWriteFailure(outcome, hostName, t)
  }
  // The answer is the item's now: its row draws from the item, so read it back before letting go.
  await rereadMobileBotQuestion(client, hostKey, uid, [questionId]).catch(() => null)
  return null
}
