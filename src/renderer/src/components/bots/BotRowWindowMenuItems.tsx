import React from 'react'
import { AppWindow, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  currentWindowKey,
  focusWindowByKey,
  ownerWindowKeyOfWorkspace,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  canMoveToNewWindow,
  moveWindowItem,
  resolveExistingWindowMoveTargets
} from '@/lib/workspace/ownership/window-move-targets'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim
} from '../../../../shared/window-ownership/window-claims'
import type { ClaimTarget } from '../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

/** Window actions of a bot row: show its window, open it in a new one, or move it to an open one. */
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
  const ownerKey = windowKey ?? ownerWindowKeyOfWorkspace(claim.homeWorkspaceKey, bot.hostId)
  const destinations = resolveExistingWindowMoveTargets(claim, ownerKey, snapshot, offline)
  const canOpenInNewWindow = allowPopOut && canMoveToNewWindow(ownerKey, snapshot)
  if (!windowKey && !canOpenInNewWindow && destinations.length === 0) {
    return null
  }

  const handleShowWindow = (): void => {
    if (!windowKey) {
      return
    }
    void focusWindowByKey(windowKey).catch((error: unknown) => {
      console.warn('[ownership] Focus bot window failed:', error)
    })
  }
  const handleMove = (target: ClaimTarget): void => {
    const fallback =
      target === 'new-window'
        ? t('bots.windowMenu.failed', 'Could not open bot in a new window.')
        : target.windowKey === MAIN_WINDOW_KEY
          ? t('bots.windowMenu.moveBackFailed', 'Could not move bot back to main window.')
          : t('tabWindow.failed', 'Could not move to that window.')
    void moveWindowItem(claim, ownerKey, target)
      .then((result) => {
        if (result === false) {
          toast.error(fallback)
        } else if (
          result !== true &&
          !result.ok &&
          (result.code !== 'commit_failed' || currentWindowKey() !== ownerKey)
        ) {
          // commit_failed already toasted in the source window; repeat it only when the move started elsewhere.
          toast.error(
            result.code === 'busy' || result.code === 'item_not_found'
              ? formatBotClaimRefusal(result.code, t)
              : target === 'new-window'
                ? fallback
                : t('tabWindow.failed', 'Could not move to that window.')
          )
        }
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : fallback)
      })
  }

  return (
    <>
      {windowKey ? (
        <ContextMenuItem onSelect={handleShowWindow}>
          <AppWindow className="size-3.5" />
          {t('sidebar.windowMenu.showWindow', 'Show Window')}
        </ContextMenuItem>
      ) : null}
      {canOpenInNewWindow ? (
        <ContextMenuItem disabled={offline} onSelect={() => handleMove('new-window')}>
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
                key={destination.windowKey}
                disabled={destination.disabled}
                onSelect={() => handleMove({ windowKey: destination.windowKey })}
              >
                <span className="max-w-52 truncate">{destination.label}</span>
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
    </>
  )
}
