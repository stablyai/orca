import type { Bot } from '../../../shared/bot-types'
import { resolveWorkspaceAgent } from '../../../shared/bots/work/workspace-agent-resolution'
import type { WindowOwnershipCatalogPort } from './window-ownership-ports'

export type BotHomeTabGuardSource = {
  readonly enabled: () => boolean
  readonly list: () => readonly Bot[]
}

export function createBotHomeTabGuard(
  getBots: () => BotHomeTabGuardSource | null
): NonNullable<WindowOwnershipCatalogPort['isBotHomeTab']> {
  return (hostId, workspaceKey, tab) => {
    if (tab.kind !== 'agent-session') {
      return false
    }
    const bots = getBots()
    if (!bots?.enabled()) {
      return false
    }
    const resolved = resolveWorkspaceAgent(bots.list(), workspaceKey, hostId)
    return (
      resolved !== null &&
      resolved.homeSessionId !== null &&
      tab.entityId === resolved.homeSessionId
    )
  }
}
