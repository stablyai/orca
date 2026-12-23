import React from 'react'
import { AppWindow, LogIn, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  claimWindowItem,
  focusWindowByKey,
  isMainWindow,
  openBotInNewWindow,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export function BotRowWindowMenuItems({
  bot,
  home,
  windowKey,
  offline,
  allowPopOut = true
}: {
  bot: Pick<Bot, 'id' | 'hostId'> & { readonly name?: string }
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
  const canOpenView = allowPopOut && typeof window.api?.ownership?.openBotView === 'function'

  const handleOpenBotView = (): void => {
    void openBotInNewWindow({
      hostId: bot.hostId,
      botId: bot.id,
      homeWorkspaceKey,
      ...(bot.name ? { title: bot.name } : {})
    })
      .then((result) => {
        if (!result.ok) {
          toast.error(t('bots.windowMenu.failed', 'Could not open bot in a new window.'))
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
        {canOpenView ? (
          <ContextMenuItem disabled={offline} onSelect={handleOpenBotView}>
            <SquareArrowOutUpRight className="size-3.5" />
            {t('bots.windowMenu.openBotInNewWindow', 'Open Bot in New Window')}
          </ContextMenuItem>
        ) : null}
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

  if (!allowPopOut) {
    return null
  }

  const showMoveToNewWindow = isMainWindow()
  if (!canOpenView && !showMoveToNewWindow) {
    return null
  }

  const handleMoveToNewWindow = (): void => {
    const claim: BotWindowClaim = {
      kind: 'bot',
      hostId: bot.hostId,
      homeWorkspaceKey,
      botId: bot.id
    }
    void claimWindowItem(claim, 'new-window')
      .then((result) => {
        // commit_failed already raised ownership:moveFailed and its error toast.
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
      {canOpenView ? (
        <ContextMenuItem disabled={offline} onSelect={handleOpenBotView}>
          <SquareArrowOutUpRight className="size-3.5" />
          {t('bots.windowMenu.openBotInNewWindow', 'Open Bot in New Window')}
        </ContextMenuItem>
      ) : null}
      {showMoveToNewWindow ? (
        <ContextMenuItem disabled={offline} onSelect={handleMoveToNewWindow}>
          <AppWindow className="size-3.5" />
          {t('bots.windowMenu.moveToNewWindow', 'Move Bot to New Window')}
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />
    </>
  )
}
