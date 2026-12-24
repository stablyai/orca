import { isBotHome, type BotHomeOwner } from '../../../../shared/bots/bot-homes'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import { isCurrentLinkOpenTurn } from '@/lib/links/link-open-request'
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

export function isStaleSelfDelivery(request: BotOpenRequest): boolean {
  return (
    request.pdfPageSourceTurn !== undefined && !isCurrentLinkOpenTurn(request.pdfPageSourceTurn)
  )
}

export function findBotHomeWorkspace(bot: BotHomeOwner) {
  return selectFolderWorkspaces(useAppStore.getState()).find(
    (folder) => !folder.connectionId && isBotHome(folder, bot)
  )
}
