import React from 'react'
import { AppWindow, ArrowUpRight, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import {
  MAIN_WINDOW_KEY,
  type WorkspaceWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import type {
  ClaimRefusalCode,
  WindowMoveDestination,
  WindowMoveDestinationsResult
} from '../../../../../../shared/window-ownership/window-ownership-contracts'
import {
  claimWindowItem,
  currentWindowKey,
  executeWindowMoveDestination
} from '@/lib/workspace/ownership/window-ownership-client'

export function formatClaimRefusal(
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
    case 'host_outdated':
    case 'group_unsupported':
    case 'folder_project_unsupported':
    case 'invalid_target':
    case 'target_failed':
    case 'commit_failed':
      return t('sidebar.windowMenu.failed', 'Could not move workspace to window.')
  }
}

export function WorktreeWindowMenuItems({
  claim,
  resolved,
  disabled
}: {
  claim: WorkspaceWindowClaim
  resolved: WindowMoveDestinationsResult | null
  disabled?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!resolved) {
    return null
  }

  const thisWindowKey = currentWindowKey()
  const showShowWindow = resolved.currentOwnerWindowKey !== thisWindowKey
  const canOpenInNewWindow = resolved.canOpenInNewWindow
  const destinations = resolved.destinations

  if (!showShowWindow && !canOpenInNewWindow && destinations.length === 0) {
    return null
  }

  const handleShowWindow = (): void => {
    const select = typeof window !== 'undefined' ? window.api?.ownership?.select : undefined
    if (!select) {
      return
    }
    void select({ hostId: claim.hostId, workspaceKey: claim.workspaceKey }, { focus: true }).catch(
      (error: unknown) => {
        console.warn('[ownership] Show Window failed:', error)
      }
    )
  }

  const handleOpenInNewWindow = (): void => {
    void claimWindowItem(claim, 'new-window', { sourceWindowKey: resolved.currentOwnerWindowKey })
      .then((result) => {
        if (
          !result.ok &&
          (result.code !== 'commit_failed' || thisWindowKey !== resolved.currentOwnerWindowKey)
        ) {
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
    void executeWindowMoveDestination(claim, destination, resolved.currentOwnerWindowKey)
      .then((result) => {
        if (
          !result.ok &&
          (result.code !== 'commit_failed' || thisWindowKey !== resolved.currentOwnerWindowKey)
        ) {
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
          <SquareArrowOutUpRight className="size-3.5" />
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
                key={`${destination.action}:${destination.windowKey}`}
                disabled={disabled || destination.disabled}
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
