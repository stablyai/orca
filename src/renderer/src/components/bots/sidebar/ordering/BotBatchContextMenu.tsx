import { MoveToBotFolder } from '../../folders/BotFolderMenu'
import React, { useMemo } from 'react'
import { BellMinus, BellRing, Mail, MailOpen, Pause, Play, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  type ConfirmationDialogOptions,
  useConfirmationDialog
} from '@/lib/confirmation/confirmation-dialog-context'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import {
  describeRendererWindowClaim,
  formatRendererWindowClaimsOverflow
} from '@/lib/workspace/ownership/describe-window-claim'
import { formatWindowLabelFromSnapshot } from '@/lib/workspace/ownership/window-label-format'
import {
  currentWindowKey,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { resolveBotBatchMenuPlan } from './bot-batch-menu-policy'
import { BotBatchWindowMenuItems } from './BotBatchWindowMenuItems'
import { botsDeleteText } from '#shared/bots/deletion/bot-delete-copy'
import { DialogDescription } from '@/components/ui/dialog'
import { botAgentLabel, botErrorMessage } from '../../core/bot-presentation'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import {
  deleteConfirmedBot,
  deleteQuestionText,
  readBotToDelete,
  type BotToDelete
} from '../../core/use-delete-bot'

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

/** One text when every bot goes the same way, else a line for each. */
function batchDeleteText(
  asked: readonly BotToDelete[],
  t: ReturnType<typeof useTranslate>
): Pick<ConfirmationDialogOptions, 'description' | 'details'> {
  if (asked.length === 1) {
    return { description: `${asked[0].bot.name}: ${deleteQuestionText(t, asked[0])}` }
  }
  const plans = asked.flatMap(({ plan, again }) => (plan && !again ? [plan] : []))
  const names = formatBotNamesSummary(
    asked.map(({ bot }) => bot),
    t
  )
  const alike =
    plans.length === asked.length ? botsDeleteText(t, plans, names, botAgentLabel) : null
  if (alike) {
    return { description: alike }
  }
  return {
    details: (
      <DialogDescription asChild>
        <ul className="scrollbar-sleek max-h-60 space-y-2 overflow-y-auto">
          {asked.map((entry) => (
            <li key={`${entry.bot.hostId}:${entry.bot.id}`}>
              <span className="font-medium text-foreground">{entry.bot.name}:</span>{' '}
              {deleteQuestionText(t, entry)}
            </li>
          ))}
        </ul>
      </DialogDescription>
    )
  }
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
      // A bot whose computer can't be reached was named by its toast, and stays.
      let asked = (await Promise.all(botsToDelete.map(readBotToDelete))).filter(
        (entry) => entry !== null
      )
      while (asked.length > 0) {
        const confirmed = await confirm({
          title: t('bots.batchMenu.deleteTitle', 'Delete {{count}} bots?', {
            count: asked.length,
            defaultValue_one: 'Delete {{count}} bot?'
          }),
          ...batchDeleteText(asked, t),
          confirmLabel: t('bots.batchMenu.deleteConfirm', 'Delete {{count}} bots', {
            count: asked.length,
            defaultValue_one: 'Delete {{count}} bot'
          }),
          confirmVariant: 'destructive',
          ignoresOpeningGesture: 'buttons'
        })
        if (!confirmed) {
          return
        }
        const changedBots: BotToDelete[] = []
        for (const entry of asked) {
          const { changed } = await deleteConfirmedBot(entry)
          if (changed) {
            changedBots.push({ bot: entry.bot, plan: changed, again: true })
          }
        }
        asked = changedBots
      }
    })()
  }

  const isUnreadAction = unreadTargets.length > 0
  const readCount = isUnreadAction ? unreadTargets.length : readToggleTargets.length
  const shouldMute = unmutedWorkspaceIds.length > 0

  return (
    <ContextMenuContent className="w-60">
      <ContextMenuLabel>
        {t('bots.items.selected', '{{count}} selected', { count: entries.length })}
      </ContextMenuLabel>
      <ContextMenuSeparator />
      <BotBatchWindowMenuItems
        snapshot={snapshot}
        eligibleBotClaims={eligibleBotClaims}
        eligibleGroupCount={eligibleGroupCount}
        poppedDirectClaims={poppedDirectClaims}
        allEligiblePopped={allEligiblePopped}
        soleTargetWindowKey={soleTargetWindowKey}
        moveDestinations={moveDestinations}
        onClearSelection={onClearSelection}
      />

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
