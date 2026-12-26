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
import {
  claimWindowItems,
  focusWindowByKey,
  isMainWindow,
  releaseWindowItems
} from '@/lib/workspace/ownership/window-ownership-client'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import {
  workspaceIdentityOf,
  type BotWindowClaim,
  type WindowOwnershipSnapshot
} from '../../../../../../shared/window-ownership/window-claims'
import type { WindowMoveDestination } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import {
  landsOnlyInMain,
  releaseDestinationsOf
} from '../../../../../../shared/window-ownership/window-release-destinations'

/** Window actions section for a multi-selected Bots sidebar batch menu. */
export function BotBatchWindowMenuItems({
  snapshot,
  eligibleBotClaims,
  eligibleGroupCount,
  poppedDirectClaims,
  allEligiblePopped,
  soleTargetWindowKey,
  moveDestinations,
  onClearSelection
}: {
  snapshot: WindowOwnershipSnapshot
  eligibleBotClaims: readonly BotWindowClaim[]
  eligibleGroupCount: number
  poppedDirectClaims: readonly BotWindowClaim[]
  allEligiblePopped: boolean
  soleTargetWindowKey: string | null
  moveDestinations: readonly WindowMoveDestination[]
  onClearSelection?: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const supportsWindows =
    typeof window !== 'undefined' &&
    Boolean(window.api?.ownership) &&
    typeof window.api?.runtime?.call === 'function'
  const showWindowSection =
    supportsWindows &&
    (isMainWindow() || poppedDirectClaims.length > 0 || moveDestinations.length > 0)
  if (!showWindowSection) {
    return null
  }

  const handleOpenInNewWindow = (): void => {
    if (eligibleBotClaims.length === 0) {
      return
    }
    const clear = onClearSelection
    void claimWindowItems(eligibleBotClaims, 'new-window')
      .then((result) => {
        if (result.ok) {
          clear?.()
        } else if (result.code !== 'commit_failed') {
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

  const handleShowWindow = (): void => {
    if (!soleTargetWindowKey) {
      return
    }
    onClearSelection?.()
    void focusWindowByKey(soleTargetWindowKey).catch((error: unknown) => {
      console.warn('[ownership] Focus bot window failed:', error)
    })
  }

  const handleMoveBack = (): void => {
    const clear = onClearSelection
    const work = releaseWindowItems(poppedDirectClaims, soleTargetWindowKey ?? undefined)
    void work
      .then((ok) => {
        if (ok) {
          clear?.()
        }
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('bots.windowMenu.moveBackFailed', 'Could not move bot back to main window.')
        )
      })
  }

  const handleMoveToDestination = (destination: WindowMoveDestination): void => {
    const claimsToMove = eligibleBotClaims.filter(
      (claim) =>
        (snapshot.ownerByWorkspace[workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey)] ??
          null) !== destination.windowKey
    )
    if (claimsToMove.length === 0) {
      return
    }
    const clear = onClearSelection
    void claimWindowItems(claimsToMove, { windowKey: destination.windowKey })
      .then((result) => {
        if (result.ok) {
          clear?.()
        } else if (result.code !== 'commit_failed') {
          toast.error(
            result.code === 'busy' || result.code === 'item_not_found'
              ? formatBotClaimRefusal(result.code, t)
              : t('tabWindow.failed', 'Could not move to that window.')
          )
        }
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('tabWindow.failed', 'Could not move to that window.')
        )
      })
  }

  const openLabel =
    eligibleBotClaims.length > 0
      ? eligibleGroupCount > 0
        ? t('bots.windowMenu.openItemsInNewWindow', 'Open {{count}} in New Window', {
            count: eligibleBotClaims.length
          })
        : t('bots.windowMenu.openCountInNewWindow', 'Open {{count}} Bots in New Window', {
            count: eligibleBotClaims.length,
            defaultValue_one: 'Open {{count}} Bot in New Window'
          })
      : t('sidebar.windowMenu.openInNewWindow', 'Open in New Window')

  const moveBackLabel = !landsOnlyInMain(releaseDestinationsOf(poppedDirectClaims, snapshot))
    ? t('tabWindow.moveBack', 'Move Back')
    : allEligiblePopped
      ? t('sidebar.windowMenu.moveBackToMainWindow', 'Move to Main Window')
      : t('sidebar.windowMenu.moveCountBackToMainWindow', 'Move {{count}} to Main Window', {
          count: poppedDirectClaims.length
        })

  return (
    <>
      {soleTargetWindowKey ? (
        <>
          <ContextMenuItem onSelect={handleShowWindow}>
            <AppWindow className="size-3.5" />
            {t('sidebar.windowMenu.showWindow', 'Show Window')}
          </ContextMenuItem>
          <ContextMenuItem onSelect={handleMoveBack}>
            <LogIn className="size-3.5 rotate-180" />
            {moveBackLabel}
          </ContextMenuItem>
        </>
      ) : (
        <>
          <ContextMenuItem
            disabled={eligibleBotClaims.length === 0}
            onSelect={handleOpenInNewWindow}
          >
            <SquareArrowOutUpRight className="size-3.5" />
            {openLabel}
          </ContextMenuItem>
          {poppedDirectClaims.length > 0 ? (
            <ContextMenuItem onSelect={handleMoveBack}>
              <LogIn className="size-3.5 rotate-180" />
              {moveBackLabel}
            </ContextMenuItem>
          ) : null}
        </>
      )}
      {moveDestinations.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            <AppWindow className="size-3.5" />
            {t('sidebar.windowMenu.moveToWindow', 'Move to Window')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {moveDestinations.map((destination) => (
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
