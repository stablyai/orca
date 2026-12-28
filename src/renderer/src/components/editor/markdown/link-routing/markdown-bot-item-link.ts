import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { openBotItemReference } from '@/components/bots/items/opening/bot-item-open'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { getLinkSourceLocalOpenOwner } from '@/lib/browser/navigation/link-source-local-open-owner'
import { useAppStore } from '@/store'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'

export function openMarkdownBotItem(
  number: number,
  worktreeId: string | null,
  sourceOwner: HttpLinkSourceOwner
): void {
  if (
    !worktreeId ||
    !readBotsEnabled() ||
    sourceOwner.kind === 'ssh' ||
    sourceOwner.kind === 'unknown'
  ) {
    return
  }
  // Item numbers are host-local. Never resolve a file against the foreground chat's bot.
  const hostId = getLinkSourceLocalOpenOwner(useAppStore.getState(), sourceOwner, worktreeId)
  const explicitHost = sourceOwner.kind === 'local' ? 'local' : sourceOwner.executionHostId
  if (hostId === 'unresolved' || (explicitHost && hostId !== explicitHost)) {
    return
  }
  const bot = findBotByWorkspace(readBots(), worktreeId, hostId)
  if (bot) {
    openBotItemReference({ bot, group: false }, number)
    return
  }
  const group = botOfHomeWorkspace(readBotGroupsOnHost(hostId) ?? [], worktreeId)
  if (group) {
    openBotItemReference({ bot: group, group: true }, number)
  }
}
