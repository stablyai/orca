import { botHomeKey, type BotHomeOf } from '#shared/bots/chats/bot-home-of'

export const homeLockKey = (botId: string, of: BotHomeOf) => `${botId}:${botHomeKey(of)}`
export const sessionLockKey = (botId: string, root: string) => `${botId}:session:${root}`
