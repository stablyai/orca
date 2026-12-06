import React, { useMemo } from 'react'
import { ArrowUpRight, LogIn, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { useAppStore } from '@/store/index'
import {
  claimWindowItems,
  currentWindowKey,
  focusWindowByKey,
  releaseWindowItem,
  releaseWindowItems,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../../shared/window-ownership/window-claims'
import type { ClaimRefusalCode } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { resolveWorkspaceBatchWindowMenuPlan } from './workspace-batch-window-policy'

function formatBatchClaimRefusal(
  code: ClaimRefusalCode,
  t: ReturnType<typeof useTranslate>
): string {
  switch (code) {
    case 'busy':
      return t('sidebar.windowMenu.busy', 'Workspace is already moving between windows.')
    case 'workspace_archived':
      return t(
        'sidebar.windowMenu.archived',
        'Archived workspaces cannot be opened in a new window.'
      )
    case 'item_not_found':
      return t('sidebar.windowMenu.notFound', 'Workspace is no longer available.')
    case 'group_unsupported':
    case 'folder_project_unsupported':
    case 'invalid_target':
    case 'target_failed':
    case 'commit_failed':
      return t('sidebar.windowMenu.failed', 'Could not move workspace to window.')
  }
}

export function WorktreeBatchWindowMenuItems({
  worktrees,
  disabled
}: {
  worktrees: readonly Worktree[]
  disabled?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const supportsWindows =
    typeof window !== 'undefined' &&
    Boolean(window.api?.ownership) &&
    typeof window.api?.runtime?.call === 'function'
  const repos = useAppStore((s) => s.repos)
  const repoMap = useMemo(() => new Map(repos.map((repo) => [repo.id, repo])), [repos])
  const defaultHostId = LOCAL_EXECUTION_HOST_ID
  const snapshot = useWindowOwnershipSnapshot()
  const bots = useBots(supportsWindows)
  const botHomeIdentities = useMemo(
    () =>
      new Set(
        bots.map((bot) =>
          workspaceIdentityOf(bot.hostId, folderWorkspaceKey(bot.folderWorkspaceId))
        )
      ),
    [bots]
  )
  const thisWindowKey = currentWindowKey()

  const plan = useMemo(
    () =>
      resolveWorkspaceBatchWindowMenuPlan({
        worktrees,
        repoMap,
        defaultHostId,
        snapshot,
        thisWindowKey,
        botHomeIdentities
      }),
    [worktrees, repoMap, defaultHostId, snapshot, thisWindowKey, botHomeIdentities]
  )

  if (!supportsWindows) {
    return null
  }

  const { eligibleClaims, poppedDirectClaims, allEligiblePopped, soleTargetWindowKey } = plan

  const handleOpenInNewWindow = (): void => {
    if (eligibleClaims.length === 0) {
      return
    }
    void claimWindowItems(eligibleClaims, 'new-window')
      .then((result) => {
        if (!result.ok && result.code !== 'commit_failed') {
          toast.error(formatBatchClaimRefusal(result.code, t))
        }
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('sidebar.windowMenu.failed', 'Could not move workspace to window.')
        )
      })
  }

  const handleShowWindow = (): void => {
    if (!soleTargetWindowKey) {
      return
    }
    void focusWindowByKey(soleTargetWindowKey).catch((error: unknown) => {
      console.warn('[ownership] Show Window failed:', error)
    })
  }

  const handleMoveBack = (): void => {
    const work = soleTargetWindowKey
      ? releaseWindowItem(soleTargetWindowKey)
      : releaseWindowItems(poppedDirectClaims)
    void work.catch((error: unknown) => {
      toast.error(
        error instanceof Error
          ? error.message
          : t('sidebar.windowMenu.failed', 'Could not move workspace to window.')
      )
    })
  }

  const openLabel =
    eligibleClaims.length > 0
      ? t('sidebar.windowMenu.openCountInNewWindow', 'Open {{count}} Workspaces in New Window', {
          count: eligibleClaims.length,
          defaultValue_one: 'Open {{count}} Workspace in New Window'
        })
      : t('sidebar.windowMenu.openInNewWindow', 'Open in New Window')

  const moveBackLabel = allEligiblePopped
    ? t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')
    : t('sidebar.windowMenu.moveCountBackToMainWindow', 'Move {{count}} Back to Main Window', {
        count: poppedDirectClaims.length
      })

  return (
    <>
      <DropdownMenuSeparator />
      {soleTargetWindowKey ? (
        <>
          <DropdownMenuItem onSelect={handleShowWindow} disabled={disabled}>
            <ArrowUpRight className="size-3.5" />
            {t('sidebar.windowMenu.showWindow', 'Show Window')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={handleMoveBack} disabled={disabled}>
            <LogIn className="size-3.5 rotate-180" />
            {t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')}
          </DropdownMenuItem>
        </>
      ) : (
        <>
          <DropdownMenuItem
            onSelect={handleOpenInNewWindow}
            disabled={disabled || eligibleClaims.length === 0}
          >
            <SquareArrowOutUpRight className="size-3.5" />
            {openLabel}
          </DropdownMenuItem>
          {poppedDirectClaims.length > 0 ? (
            <DropdownMenuItem onSelect={handleMoveBack} disabled={disabled}>
              <LogIn className="size-3.5 rotate-180" />
              {moveBackLabel}
            </DropdownMenuItem>
          ) : null}
        </>
      )}
    </>
  )
}
