import React from 'react'
import { AppWindow, LogIn, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  claimWindowItem,
  focusWindowByKey,
  isMainWindow,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'

export function BotRowWindowMenuItems({
  bot,
  home,
  windowKey,
  offline,
  allowPopOut = true
}: {
  bot: Pick<Bot, 'id' | 'hostId'>
  home: FolderWorkspace
  windowKey: string | null
  offline: boolean
  allowPopOut?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const supportsWindows =
    typeof window !== 'undefined' &&
    Boolean(window.api?.ownership) &&
    typeof window.api?.runtime?.call === 'function'
  if (!supportsWindows) {
    return null
  }
  const homeWorkspaceKey = folderWorkspaceKey(home.id)

  if (windowKey) {
    const handleShowWindow = (): void => {
      void focusWindowByKey(windowKey).catch((error: unknown) => {
        console.warn('[ownership] Focus bot window failed:', error)
      })
    }
    const handleMoveBack = (): void => {
      void releaseWindowItem(windowKey).catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('bots.windowMenu.moveBackFailed', 'Could not move bot back to main window.')
        )
      })
    }
    return (
      <>
        <ContextMenuItem onSelect={handleShowWindow}>
          <AppWindow className="size-3.5" />
          {t('sidebar.windowMenu.showWindow', 'Show Window')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={handleMoveBack}>
          <LogIn className="size-3.5 rotate-180" />
          {t('bots.windowMenu.moveBackToMainWindow', 'Move back to main window')}
        </ContextMenuItem>
        <ContextMenuSeparator />
      </>
    )
  }

  if (!allowPopOut || !isMainWindow()) {
    return null
  }

  const handleOpenInNewWindow = (): void => {
    const claim: BotWindowClaim = {
      kind: 'bot',
      hostId: bot.hostId,
      homeWorkspaceKey,
      botId: bot.id
    }
    void claimWindowItem(claim, 'new-window')
      .then((result) => {
        if (!result.ok && result.code !== 'commit_failed') {
          toast.error(formatBotClaimRefusal(result.code, t))
        }
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('bots.windowMenu.failed', 'Could not open bot in a new window.')
        )
      })
  }

  return (
    <>
      <ContextMenuItem disabled={offline} onSelect={handleOpenInNewWindow}>
        <SquareArrowOutUpRight className="size-3.5" />
        {t('sidebar.windowMenu.openInNewWindow', 'Open in New Window')}
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  )
}
