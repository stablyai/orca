import React from 'react'
import { AppWindow, LogIn, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { WindowDestinationLabel } from '@/components/window-ownership/WindowDestinationLabel'
import { useTranslate } from '@/i18n/use-translate'
import { describeRendererWindowClaim } from '@/lib/workspace/ownership/describe-window-claim'
import {
  claimWindowItem,
  currentWindowKey,
  executeWindowMoveDestination,
  focusWindowByKey,
  getWindowMoveDestinations,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim
} from '../../../../shared/window-ownership/window-claims'
import type { WindowMoveDestination } from '../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

/** Window actions for a bot or group chat row, driven by the shared destination planner. */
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
  const snapshot = useWindowOwnershipSnapshot()
  const supportsWindows =
    typeof window !== 'undefined' &&
    Boolean(window.api?.ownership) &&
    typeof window.api?.runtime?.call === 'function'
  if (!supportsWindows) {
    return null
  }

  const claim: BotWindowClaim = {
    kind: 'bot',
    hostId: bot.hostId,
    homeWorkspaceKey: folderWorkspaceKey(home.id),
    botId: bot.id
  }
  const resolved = getWindowMoveDestinations(claim, {
    snapshot,
    available: !offline,
    allowReleaseWhenUnavailable: true,
    describeClaim: (candidate) => describeRendererWindowClaim(candidate, useAppStore.getState(), t)
  })
  if (!resolved) {
    return null
  }

  const thisWindowKey = currentWindowKey()
  const ownerKey = windowKey ?? resolved.currentOwnerWindowKey
  const showShowWindow = ownerKey !== thisWindowKey
  const canOpenInNewWindow = allowPopOut && resolved.canOpenInNewWindow
  const mainReleaseDestination =
    resolved.destinations.find(
      (destination) => destination.action === 'release' && destination.windowKey === MAIN_WINDOW_KEY
    ) ?? null
  const otherDestinations = resolved.destinations.filter(
    (destination) => destination.windowKey !== MAIN_WINDOW_KEY
  )

  if (
    !showShowWindow &&
    !canOpenInNewWindow &&
    !mainReleaseDestination &&
    otherDestinations.length === 0
  ) {
    return null
  }

  const handleShowWindow = (): void => {
    void focusWindowByKey(ownerKey).catch((error: unknown) => {
      console.warn('[ownership] Focus bot window failed:', error)
    })
  }

  const handleOpenInNewWindow = (): void => {
    void claimWindowItem(claim, 'new-window', { sourceWindowKey: ownerKey })
      .then((result) => {
        if (!result.ok && (result.code !== 'commit_failed' || thisWindowKey !== ownerKey)) {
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

  const handleMoveToDestination = (destination: WindowMoveDestination): void => {
    const fallback =
      destination.windowKey === MAIN_WINDOW_KEY
        ? t('bots.windowMenu.moveBackFailed', 'Could not move bot back to main window.')
        : t('tabWindow.failed', 'Could not move to that window.')
    void executeWindowMoveDestination(claim, destination, ownerKey)
      .then((result) => {
        if (!result.ok && (result.code !== 'commit_failed' || thisWindowKey !== ownerKey)) {
          toast.error(
            result.code === 'busy' || result.code === 'item_not_found'
              ? formatBotClaimRefusal(result.code, t)
              : fallback
          )
        }
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : fallback)
      })
  }

  return (
    <>
      {showShowWindow ? (
        <ContextMenuItem onSelect={handleShowWindow}>
          <AppWindow className="size-3.5" />
          {t('sidebar.windowMenu.showWindow', 'Show Window')}
        </ContextMenuItem>
      ) : null}
      {canOpenInNewWindow ? (
        <ContextMenuItem disabled={offline} onSelect={handleOpenInNewWindow}>
          <SquareArrowOutUpRight className="size-3.5" />
          {t('sidebar.windowMenu.openInNewWindow', 'Open in New Window')}
        </ContextMenuItem>
      ) : null}
      {mainReleaseDestination ? (
        <ContextMenuItem onSelect={() => handleMoveToDestination(mainReleaseDestination)}>
          <LogIn className="size-3.5 rotate-180" />
          {t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')}
        </ContextMenuItem>
      ) : null}
      {otherDestinations.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger
            disabled={otherDestinations.every((destination) => destination.disabled)}
          >
            <AppWindow className="size-3.5" />
            {t('sidebar.windowMenu.moveToWindow', 'Move to Window')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {otherDestinations.map((destination) => (
              <ContextMenuItem
                key={`${destination.action}:${destination.windowKey}`}
                disabled={destination.disabled}
                onSelect={() => handleMoveToDestination(destination)}
              >
                <WindowDestinationLabel destination={destination} />
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
    </>
  )
}
