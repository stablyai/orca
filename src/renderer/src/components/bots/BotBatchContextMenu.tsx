import { MoveToBotFolder } from './BotFolderMenu'
import React, { useMemo } from 'react'
import {
  AppWindow,
  BellMinus,
  BellRing,
  LogIn,
  Mail,
  MailOpen,
  Pause,
  Play,
  SquareArrowOutUpRight,
  Trash2,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { WindowDestinationLabel } from '@/components/window-ownership/WindowDestinationLabel'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import {
  describeRendererWindowClaim,
  formatRendererWindowClaimsOverflow
} from '@/lib/workspace/ownership/describe-window-claim'
import { formatWindowLabelFromSnapshot } from '@/lib/workspace/ownership/window-label-format'
import {
  claimWindowItems,
  currentWindowKey,
  focusWindowByKey,
  isMainWindow,
  releaseWindowItem,
  releaseWindowItems,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { WindowMoveDestination } from '../../../../shared/window-ownership/window-ownership-contracts'
import { resolveBotBatchMenuPlan } from './bot-batch-menu-policy'
import { botErrorMessage } from './bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import { deleteConfirmedBot } from './use-delete-bot'

const EMPTY_MUTED_MAP: Readonly<Record<string, boolean>> = {}

const isHostOffline = (hostId: ExecutionHostId): boolean => readBotHostState(hostId) !== 'live'
const isSharedHost = (hostId: ExecutionHostId): boolean => sharedBotHostOf(hostId) !== null

function formatBotNamesSummary(bots: readonly Bot[], t: ReturnType<typeof useTranslate>): string {
  const maxVisible = 5
  const names = bots.slice(0, maxVisible).map((bot) => bot.name)
  const extra = bots.length - names.length
  if (extra <= 0) {
    return names.join(', ')
  }
  return t('bots.batchMenu.andMore', '{{names}} and {{count}} more', {
    names: names.join(', '),
    count: extra
  })
}

/** Bulk context menu rendered when right-clicking inside a 2+ selection in the Bots sidebar. */
export function BotBatchContextMenuContent({
  entries,
  onClearSelection
}: {
  entries: readonly BotSidebarSelectionEntry[]
  onClearSelection?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const snapshot = useWindowOwnershipSnapshot()
  const notificationsMutedByWorktree = useAppStoreKey(
    'notificationsMutedByWorktree',
    (notificationsMutedByWorktree) => notificationsMutedByWorktree ?? EMPTY_MUTED_MAP
  )
  const setWorkspaceUnreadByUser = appStoreActions.setWorkspaceUnreadByUser
  const toggleWorktreeNotificationsMuted = appStoreActions.toggleWorktreeNotificationsMuted
  const thisWindowKey = currentWindowKey()

  const supportsWindows =
    typeof window !== 'undefined' &&
    Boolean(window.api?.ownership) &&
    typeof window.api?.runtime?.call === 'function'

  const plan = useMemo(
    () =>
      resolveBotBatchMenuPlan({
        entries,
        snapshot,
        thisWindowKey,
        notificationsMutedByWorktree,
        isHostOffline,
        isSharedHost,
        describeClaim: (claim) => describeRendererWindowClaim(claim, useAppStore.getState(), t),
        formatOverflow: (count) => formatRendererWindowClaimsOverflow(count, t),
        fallbackWindowLabel: (windowKey) => formatWindowLabelFromSnapshot(windowKey, snapshot, t)
      }),
    [entries, snapshot, thisWindowKey, notificationsMutedByWorktree, t]
  )

  const {
    eligibleBotClaims,
    eligibleGroupCount,
    poppedDirectClaims,
    allEligiblePopped,
    soleTargetWindowKey,
    moveDestinations,
    pausableBots,
    resumableBots,
    unreadTargets,
    readToggleTargets,
    unmutedWorkspaceIds,
    allWorkspaceIds,
    deletableBots
  } = plan

  const showWindowSection =
    supportsWindows &&
    (isMainWindow() || poppedDirectClaims.length > 0 || moveDestinations.length > 0)

  const handleOpenInNewWindow = (): void => {
    if (eligibleBotClaims.length === 0) {
      return
    }
    onClearSelection?.()
    void claimWindowItems(eligibleBotClaims, 'new-window')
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
    onClearSelection?.()
    const work = soleTargetWindowKey
      ? releaseWindowItem(soleTargetWindowKey)
      : releaseWindowItems(poppedDirectClaims)
    void work.catch((error: unknown) => {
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
    onClearSelection?.()
    void claimWindowItems(claimsToMove, { windowKey: destination.windowKey })
      .then((result) => {
        if (!result.ok && result.code !== 'commit_failed') {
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

  const handleSetPaused = (bots: readonly Bot[], paused: boolean): void => {
    onClearSelection?.()
    void Promise.allSettled(bots.map((bot) => updateBot(bot, { paused }))).then((results) => {
      const failed = results.find((result) => result.status === 'rejected')
      if (failed?.status === 'rejected') {
        toast.error(botErrorMessage(failed.reason))
      }
    })
  }

  const handleMarkReadToggle = (): void => {
    const markUnread = unreadTargets.length === 0
    const targets = markUnread ? readToggleTargets : unreadTargets
    for (const target of targets) {
      setWorkspaceUnreadByUser(target.workspaceId, markUnread, target.hostId)
    }
    onClearSelection?.()
  }

  const handleMuteToggle = (): void => {
    const targets = unmutedWorkspaceIds.length > 0 ? unmutedWorkspaceIds : allWorkspaceIds
    for (const workspaceId of targets) {
      toggleWorktreeNotificationsMuted(workspaceId)
    }
    onClearSelection?.()
  }

  const handleDeleteAll = (): void => {
    if (deletableBots.length === 0) {
      return
    }
    const botsToDelete = [...deletableBots]
    onClearSelection?.()
    void (async () => {
      const confirmed = await confirm({
        title: t('bots.batchMenu.deleteTitle', 'Delete {{count}} bots?', {
          count: botsToDelete.length,
          defaultValue_one: 'Delete {{count}} bot?'
        }),
        description: t(
          'bots.batchMenu.deleteDescription',
          'Their folders stay on disk, with their soul and memory: {{names}}.',
          { names: formatBotNamesSummary(botsToDelete, t) }
        ),
        confirmLabel: t('bots.batchMenu.deleteConfirm', 'Delete {{count}} bots', {
          count: botsToDelete.length,
          defaultValue_one: 'Delete {{count}} bot'
        }),
        confirmVariant: 'destructive'
      })
      if (!confirmed) {
        return
      }
      for (const bot of botsToDelete) {
        await deleteConfirmedBot(bot)
      }
    })()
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

  const moveBackLabel = allEligiblePopped
    ? t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')
    : t('sidebar.windowMenu.moveCountBackToMainWindow', 'Move {{count}} Back to Main Window', {
        count: poppedDirectClaims.length
      })

  const isUnreadAction = unreadTargets.length > 0
  const readCount = isUnreadAction ? unreadTargets.length : readToggleTargets.length
  const shouldMute = unmutedWorkspaceIds.length > 0

  return (
    <ContextMenuContent className="w-60">
      <ContextMenuLabel>
        {t('bots.items.selected', '{{count}} selected', { count: entries.length })}
      </ContextMenuLabel>
      <ContextMenuSeparator />
      {showWindowSection ? (
        <>
          {soleTargetWindowKey ? (
            <>
              <ContextMenuItem onSelect={handleShowWindow}>
                <AppWindow className="size-3.5" />
                {t('sidebar.windowMenu.showWindow', 'Show Window')}
              </ContextMenuItem>
              <ContextMenuItem onSelect={handleMoveBack}>
                <LogIn className="size-3.5 rotate-180" />
                {t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')}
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
      ) : null}

      <MoveToBotFolder keys={entries.map((e) => e.id)} />
      {pausableBots.length === 0 && resumableBots.length === 0 ? (
        <ContextMenuItem disabled>
          <Pause className="size-3.5" />
          {t('bots.batchMenu.pauseDisabled', 'Pause Bots')}
        </ContextMenuItem>
      ) : (
        <>
          {pausableBots.length > 0 ? (
            <ContextMenuItem onSelect={() => handleSetPaused(pausableBots, true)}>
              <Pause className="size-3.5" />
              {t('bots.batchMenu.pauseCount', 'Pause {{count}} Bots', {
                count: pausableBots.length,
                defaultValue_one: 'Pause {{count}} Bot'
              })}
            </ContextMenuItem>
          ) : null}
          {resumableBots.length > 0 ? (
            <ContextMenuItem onSelect={() => handleSetPaused(resumableBots, false)}>
              <Play className="size-3.5" />
              {t('bots.batchMenu.resumeCount', 'Resume {{count}} Bots', {
                count: resumableBots.length,
                defaultValue_one: 'Resume {{count}} Bot'
              })}
            </ContextMenuItem>
          ) : null}
        </>
      )}

      <ContextMenuSeparator />

      <ContextMenuItem disabled={readToggleTargets.length === 0} onSelect={handleMarkReadToggle}>
        {isUnreadAction ? <MailOpen className="size-3.5" /> : <Mail className="size-3.5" />}
        {isUnreadAction
          ? t('bots.batchMenu.markCountRead', 'Mark {{count}} Read', { count: readCount })
          : t('bots.batchMenu.markCountUnread', 'Mark {{count}} Unread', { count: readCount })}
      </ContextMenuItem>
      <ContextMenuItem onSelect={handleMuteToggle}>
        {shouldMute ? <BellMinus className="size-3.5" /> : <BellRing className="size-3.5" />}
        {shouldMute
          ? t('bots.batchMenu.muteCount', 'Mute Notifications for {{count}}', {
              count: unmutedWorkspaceIds.length
            })
          : t('bots.batchMenu.unmuteCount', 'Unmute Notifications for {{count}}', {
              count: allWorkspaceIds.length
            })}
      </ContextMenuItem>

      {onClearSelection ? (
        <ContextMenuItem onSelect={onClearSelection}>
          <X className="size-3.5" />
          {t('bots.items.pill.clear', 'Clear selection')}
        </ContextMenuItem>
      ) : null}

      <ContextMenuSeparator />

      <ContextMenuItem
        variant="destructive"
        disabled={deletableBots.length === 0}
        onSelect={handleDeleteAll}
      >
        <Trash2 className="size-3.5" />
        {deletableBots.length > 0
          ? t('bots.batchMenu.deleteCount', 'Delete {{count}} Bots…', {
              count: deletableBots.length,
              defaultValue_one: 'Delete {{count}} Bot…'
            })
          : t('bots.batchMenu.deleteDisabled', 'Delete Bots…')}
      </ContextMenuItem>
    </ContextMenuContent>
  )
}
