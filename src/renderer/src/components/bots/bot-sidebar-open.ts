import { toast } from 'sonner'
import type { Bot } from '../../../../shared/bot-types'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { endSharedBotPendingOpen, rememberSharedBotOpen } from '@/lib/shared-bot-pending-open'
import { endTeammateView } from '@/runtime/teammate-view/teammate-view-owner'
import { useAppStore } from '@/store'
import { revealBotHome } from './BotHoverNeedsYou'
import { botErrorMessage } from './bot-presentation'

// Each row open; a Home open still out yields to any later sidebar open.
let rowOpenClick = 0

function startSidebarHomeOpen(bot: Bot, onOpened: () => void, current?: () => boolean): void {
  void openBotHomeTab(bot, current ? { current } : undefined)
    .then((opened) => {
      if (opened) {
        onOpened()
      }
    })
    .catch((error: unknown) => {
      toast.error(botErrorMessage(error))
    })
}

/** Opens the bot's Home chat as clicking its sidebar row does; `onOpened` runs once Home opens. */
export function openBotFromSidebar(bot: Bot, onOpened: () => void): boolean {
  endSharedBotPendingOpen()
  rowOpenClick += 1
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const active = useAppStore.getState().activeWorktreeId
  // Clicking the agent's row while viewing a teammate's workspace leaves the view (settling unsaved edits first).
  if (active && isPersonWorkspaceKey(active) && homeOfPersonWorkspace(active) === home) {
    const click = rowOpenClick
    endTeammateView(home, 'agent-row', () => {
      startSidebarHomeOpen(bot, onOpened, () => click === rowOpenClick)
    })
    return true
  }
  // A shared agent its host hasn't listed has no home to open yet: it opens once listed.
  if (rememberSharedBotOpen(bot, (listed, current) => openBotHomeTab(listed, { current }))) {
    onOpened()
    return true
  }
  const click = rowOpenClick
  const start = useAppStore.getState()
  const current = (): boolean => {
    const now = useAppStore.getState()
    return (
      click === rowOpenClick &&
      now.activeView === start.activeView &&
      (now.activeWorktreeId === start.activeWorktreeId || now.activeWorktreeId === home)
    )
  }
  startSidebarHomeOpen(bot, onOpened, current)
  return true
}

export function openBotHomePanelFromSidebar(bot: Bot, onOpened: () => void): void {
  openBotFromSidebar(bot, () => {
    onOpened()
    revealBotHome()
  })
}
