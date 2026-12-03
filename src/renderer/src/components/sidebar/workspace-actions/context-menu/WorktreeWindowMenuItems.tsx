import React, { useEffect, useMemo, useState } from 'react'
import { AppWindow, ArrowUpRight, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  normalizeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import type {
  ClaimRefusalCode,
  WindowMoveDestination,
  WindowMoveDestinationsResult
} from '../../../../../../shared/window-ownership/window-ownership-contracts'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import {
  claimWindowItem,
  currentWindowKey,
  fetchWindowMoveDestinations,
  ownerWindowKeyOfWorkspace,
  releaseWindowItem,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'

function formatClaimRefusal(code: ClaimRefusalCode, t: ReturnType<typeof useTranslate>): string {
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

export function WorktreeWindowMenuItems({
  worktree,
  repo,
  menuOpen,
  disabled
}: {
  worktree: Worktree
  repo: Repo | null | undefined
  menuOpen: boolean
  disabled?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const snapshot = useWindowOwnershipSnapshot()
  const hostId = useMemo(
    () =>
      normalizeExecutionHostId(worktree.hostId) ??
      (repo ? getRepoExecutionHostId(repo) : null) ??
      getResolvedExecutionHostIdForWorktree(useAppStore.getState(), worktree.id) ??
      LOCAL_EXECUTION_HOST_ID,
    [repo, worktree.hostId, worktree.id]
  )
  const claim = useMemo<WorkspaceWindowClaim>(
    () => ({
      kind: 'workspace',
      hostId,
      workspaceKey: worktree.id,
      ...(worktree.instanceId ? { instanceId: worktree.instanceId } : {})
    }),
    [hostId, worktree.id, worktree.instanceId]
  )
  const [resolved, setResolved] = useState<WindowMoveDestinationsResult | null>(null)

  useEffect(() => {
    if (!menuOpen || worktree.isArchived) {
      setResolved(null)
      return
    }
    let cancelled = false
    void fetchWindowMoveDestinations(claim)
      .then((result) => {
        if (!cancelled) {
          setResolved(result)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolved(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [claim, menuOpen, snapshot, worktree.isArchived])

  if (worktree.isArchived) {
    return null
  }

  const thisWindowKey = currentWindowKey()
  const currentOwnerKey =
    resolved?.currentOwnerWindowKey ?? ownerWindowKeyOfWorkspace(worktree.id, hostId)
  const showShowWindow = currentOwnerKey !== thisWindowKey
  const canOpenInNewWindow = resolved ? resolved.canOpenInNewWindow : false
  const destinations = resolved?.destinations ?? []

  if (!showShowWindow && !canOpenInNewWindow && destinations.length === 0) {
    return null
  }

  const handleShowWindow = (): void => {
    const select = typeof window !== 'undefined' ? window.api?.ownership?.select : undefined
    if (!select) {
      return
    }
    void select({ hostId, workspaceKey: worktree.id }, { focus: true }).catch((error: unknown) => {
      console.warn('[ownership] Show Window failed:', error)
    })
  }

  const handleOpenInNewWindow = (): void => {
    void claimWindowItem(claim, 'new-window')
      .then((result) => {
        if (!result.ok) {
          toast.error(formatClaimRefusal(result.code, t))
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

  const handleMoveToDestination = (destination: WindowMoveDestination): void => {
    if (destination.action === 'release') {
      void releaseWindowItem(destination.releaseWindowKey, claim).catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('sidebar.windowMenu.failed', 'Could not move workspace to window.')
        )
      })
      return
    }
    void claimWindowItem(claim, destination.target)
      .then((result) => {
        if (!result.ok) {
          toast.error(formatClaimRefusal(result.code, t))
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

  const destinationLabel = (destination: WindowMoveDestination): string => {
    if (destination.kind === 'new-window') {
      return t('sidebar.windowMenu.newWindow', 'New Window')
    }
    if (destination.kind === 'main' && destination.windowKey === MAIN_WINDOW_KEY) {
      return t('sidebar.windowMenu.mainWindow', 'Main Window')
    }
    return destination.label
  }

  return (
    <>
      {showShowWindow ? (
        <DropdownMenuItem onSelect={handleShowWindow} disabled={disabled}>
          <ArrowUpRight className="size-3.5" />
          {t('sidebar.windowMenu.showWindow', 'Show Window')}
        </DropdownMenuItem>
      ) : null}
      {canOpenInNewWindow ? (
        <DropdownMenuItem onSelect={handleOpenInNewWindow} disabled={disabled}>
          <ExternalLink className="size-3.5" />
          {t('sidebar.windowMenu.openInNewWindow', 'Open in New Window')}
        </DropdownMenuItem>
      ) : null}
      {destinations.length > 0 ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={disabled}>
            <AppWindow className="size-3.5" />
            {t('sidebar.windowMenu.moveToWindow', 'Move to Window')}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {destinations.map((destination) => (
              <DropdownMenuItem
                key={
                  destination.action === 'claim'
                    ? destination.target === 'new-window'
                      ? 'claim:new-window'
                      : `claim:${destination.target.windowKey}`
                    : `release:${destination.releaseWindowKey}:${destination.windowKey}`
                }
                disabled={disabled}
                onSelect={() => handleMoveToDestination(destination)}
              >
                <span className="max-w-52 truncate">{destinationLabel(destination)}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : null}
    </>
  )
}
