// What a runtime's bot sessions do before the runtime sets the real hooks: nothing.
import type { BotSessionHooks } from '../turns/bot-turn-ended'

export const UNSET_BOT_SESSION_HOOKS: BotSessionHooks = {
  turnEnded: () => {},
  statusChanged: () => {},
  turnReplied: () => {},
  requestFailed: () => {},
  groupRoomOf: () => null,
  recentChats: async () => null,
  unansweredQuestionNote: async () => null,
  writerLines: { line: async () => null, membersAtStart: () => new Set(), forget: () => {} },
  chatsOf: async () => [],
  sendItemMail: async () => false
}
