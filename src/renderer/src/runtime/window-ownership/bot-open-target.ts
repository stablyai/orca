import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import { readHostBots, refreshBotHost } from '@/lib/bot-catalog'

export async function resolveTargetBot(request: BotOpenRequest) {
  const find = () => readHostBots(request.hostId).find((entry) => entry.id === request.botId)
  const existing = find()
  if (existing) {
    return existing
  }
  await refreshBotHost(request.hostId).catch(() => {})
  return find() ?? null
}
