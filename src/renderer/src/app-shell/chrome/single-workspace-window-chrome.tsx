import { useCallback, useMemo, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import {
  currentWindowKey,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import logo from '../../../../../resources/logo.svg'
import { hasCustomTitleBar, hasMacTrafficLights } from './app-window-chrome'
import type { AppChromeLayout } from './use-app-chrome-layout'

/** The chrome facts a workspace or tab window header reads. */
export type SingleWorkspaceHeaderLayout = Pick<
  AppChromeLayout,
  'isFullScreen' | 'showRightSidebarControls' | 'rightSidebarOpen'
>

/** Traffic-light pad on macOS, logo and app menu on custom title bars, else a small inset. */
export function WindowHeaderLeadingChrome({
  isFullScreen
}: {
  isFullScreen: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (hasMacTrafficLights && !isFullScreen) {
    return <div className="titlebar-traffic-light-pad" />
  }
  if (!hasCustomTitleBar) {
    return <div className="pl-3 shrink-0" />
  }
  return (
    <div className="flex h-full items-center shrink-0">
      <img src={logo} alt="" aria-hidden className="titlebar-logo" />
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            className="titlebar-icon-button"
            aria-label={t('auto.App.8b0b8eb54f', 'Application menu')}
            onClick={() => window.api.ui.popupMenu()}
            {...keepPaneFocusPressProps}
          >
            <MoreHorizontal size={14} />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {t('auto.App.8b0b8eb54f', 'Application menu')}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

/** Release every claim of these windows in turn (one transfer per workspace at a time); each closes once main commits. */
export function useMoveBackAction(windowKeys?: readonly string[]): {
  readonly movingBack: boolean
  readonly moveBack: () => void
} {
  const [movingBack, setMovingBack] = useState(false)
  const movingBackRef = useRef(false)
  const keysKey = windowKeys?.join('\n')
  const moveBack = useCallback(() => {
    if (movingBackRef.current) {
      return
    }
    movingBackRef.current = true
    setMovingBack(true)
    const keys = keysKey === undefined ? [currentWindowKey()] : keysKey.split('\n').filter(Boolean)
    void (async () => {
      for (const windowKey of keys) {
        await releaseWindowItem(windowKey).catch((error: unknown) => {
          console.warn('[ownership] Move back failed:', error)
        })
      }
    })().finally(() => {
      movingBackRef.current = false
      setMovingBack(false)
    })
  }, [keysKey])
  return { movingBack, moveBack }
}

/** Display facts for the workspace a single-workspace window draws. */
export function useWorkspaceHeaderIdentity(
  workspaceKey: string | null,
  hostId: ExecutionHostId | null
) {
  const repos = useAppStore((s) => s.repos)
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const parsedScope = workspaceKey ? parseWorkspaceKey(workspaceKey) : null
  const isFolder = parsedScope?.type === 'folder'
  const folderWorkspaceId = isFolder ? (parsedScope?.folderWorkspaceId ?? null) : null

  const folder = useMemo(() => {
    if (!folderWorkspaceId) {
      return null
    }
    return (
      folderWorkspaces.find(
        (item) =>
          item.id === folderWorkspaceId &&
          (!hostId || !item.executionHostId || item.executionHostId === hostId)
      ) ??
      folderWorkspaces.find((item) => item.id === folderWorkspaceId) ??
      null
    )
  }, [folderWorkspaces, hostId, folderWorkspaceId])

  const worktree = useAppStore((s) => {
    if (!workspaceKey || isFolder) {
      return null
    }
    return findKnownWorktreeById(s, workspaceKey, hostId ?? undefined) ?? null
  })

  const repo = useMemo(() => {
    if (isFolder || !workspaceKey) {
      return null
    }
    const repoId =
      worktree?.repoId ??
      (workspaceKey.includes('::') ? getRepoIdFromWorktreeId(workspaceKey) : null)
    if (!repoId) {
      return null
    }
    return (
      repos.find(
        (candidate) =>
          candidate.id === repoId && (!hostId || getRepoExecutionHostId(candidate) === hostId)
      ) ??
      repos.find((candidate) => candidate.id === repoId) ??
      null
    )
  }, [hostId, isFolder, repos, workspaceKey, worktree?.repoId])

  const workspaceLabel = isFolder
    ? (folder?.name ?? folderWorkspaceId ?? '')
    : (worktree ? resolveWorktreeDisplayName(worktree) : '') || workspaceKey || ''

  return { isFolder, repo, workspaceLabel }
}
