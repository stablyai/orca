import React from 'react'
import { AppWindow, ArrowUpRight, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import {
  claimWindowItem,
  currentWindowKey,
  executeWindowMoveDestination,
  focusWindowByKey,
  getWindowMoveDestinations,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim,
  type WindowClaim
} from '../../../../shared/window-ownership/window-claims'
import type { WindowMoveDestination } from '../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

function describeBotClaim(claim: WindowClaim): string | null {
  if (claim.kind !== 'bot') {
    return null
  }
  return (
    readHostBots(claim.hostId)
      .find((candidate) => candidate.id === claim.botId)
      ?.name?.trim() ||
    readBotGroupsOnHost(claim.hostId)
      ?.find((candidate) => candidate.id === claim.botId)
      ?.name?.trim() ||
    null
  )
}

/** Window actions for a bot row, driven by the shared destination planner. */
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
    describeClaim: describeBotClaim
  })
  if (!resolved) {
    return null
  }

  const thisWindowKey = currentWindowKey()
  const ownerKey = windowKey ?? resolved.currentOwnerWindowKey
  const showShowWindow = ownerKey !== thisWindowKey
  const canOpenInNewWindow = allowPopOut && resolved.canOpenInNewWindow
  const destinations = resolved.destinations

  if (!showShowWindow && !canOpenInNewWindow && destinations.length === 0) {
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

  const destinationLabel = (destination: WindowMoveDestination): string => {
    if (destination.kind === 'main' && destination.windowKey === MAIN_WINDOW_KEY) {
      return t('sidebar.windowMenu.mainWindow', 'Main Window')
    }
    return destination.label
  }

  return (
    <>
      {showShowWindow ? (
        <ContextMenuItem onSelect={handleShowWindow}>
          <ArrowUpRight className="size-3.5" />
          {t('sidebar.windowMenu.showWindow', 'Show Window')}
        </ContextMenuItem>
      ) : null}
      {canOpenInNewWindow ? (
        <ContextMenuItem disabled={offline} onSelect={handleOpenInNewWindow}>
          <SquareArrowOutUpRight className="size-3.5" />
          {t('sidebar.windowMenu.openInNewWindow', 'Open in New Window')}
        </ContextMenuItem>
      ) : null}
      {destinations.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger
            disabled={destinations.every((destination) => destination.disabled)}
          >
            <AppWindow className="size-3.5" />
            {t('sidebar.windowMenu.moveToWindow', 'Move to Window')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {destinations.map((destination) => (
              <ContextMenuItem
                key={`${destination.action}:${destination.windowKey}`}
                disabled={destination.disabled}
                onSelect={() => handleMoveToDestination(destination)}
              >
                <span className="max-w-52 truncate">{destinationLabel(destination)}</span>
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
    </>
  )
}
