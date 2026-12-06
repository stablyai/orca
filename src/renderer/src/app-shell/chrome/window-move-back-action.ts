import { useCallback, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  currentWindowKey,
  currentWindowWorkspaceRef,
  isBotWindow,
  isProjectWindow,
  isTabWindow,
  ownerWindowKeyOfWorkspace,
  primaryClaimForCurrentWindow,
  releaseWindowItem,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getFolderWorkspaceWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { resolveWindowClaimMembershipRoots } from '../../../../shared/window-ownership/project-membership-roots'
import {
  claimedBotHomesOf,
  hasMembershipClaim,
  MAIN_WINDOW_KEY
} from '../../../../shared/window-ownership/window-claims'
import { parentWindowKeyOfClaim } from '../../../../shared/window-ownership/window-owner-resolution'

/** Platform-aware shortcut display label for Window > Move Back to Main Window (`CmdOrCtrl+Alt+Shift+M`). */
export function formatMoveBackShortcutLabel(): string {
  const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
  return isMac ? '⌥⇧⌘M' : 'Ctrl+Alt+Shift+M'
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

/** Destination-aware label for the toolbar Move back control across workspace, tab, project, and bot windows. */
export function useMoveBackDestinationLabel(): string {
  const t = useTranslate()
  const snapshot = useWindowOwnershipSnapshot()
  const tabWindow = isTabWindow()
  const projectOrBot = isProjectWindow() || isBotWindow()
  const claim = primaryClaimForCurrentWindow(snapshot)
  const ref = currentWindowWorkspaceRef(snapshot)
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const worktreeLineageById = useAppStore((s) => s.worktreeLineageById)

  return useMemo(() => {
    if (projectOrBot) {
      return t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')
    }
    if (tabWindow) {
      const ownerKey = ref
        ? ownerWindowKeyOfWorkspace(ref.workspaceKey, ref.hostId, snapshot)
        : null
      if (!ownerKey || ownerKey === MAIN_WINDOW_KEY) {
        return t('window.workspaceHeader.moveBackToMain', 'Move back to main window')
      }
      const ownerLabel = formatWindowLabel(ownerKey, snapshot, t)
      return t('window.tabHeader.moveBackTo', 'Move back to {{window}}', { window: ownerLabel })
    }
    if (!claim || claim.kind !== 'workspace' || !hasMembershipClaim(snapshot.claims)) {
      return t('window.workspaceHeader.moveBackToMain', 'Move back to main window')
    }
    const botHomes = claimedBotHomesOf(snapshot.claims)
    const rows = [
      ...Object.values(worktreesByRepo).flat(),
      ...(botHomes.size > 0 || folderWorkspaces.length > 0
        ? folderWorkspaces.map((folder) => getFolderWorkspaceWorktree(folder))
        : [])
    ]
    const roots = resolveWindowClaimMembershipRoots(
      { rows, lineageById: worktreeLineageById },
      snapshot.claims
    )
    const parentKey = parentWindowKeyOfClaim(claim, snapshot.claims, roots, currentWindowKey())
    if (!parentKey || parentKey === MAIN_WINDOW_KEY) {
      return t('window.workspaceHeader.moveBackToMain', 'Move back to main window')
    }
    const parentKind = snapshot.claims.find((entry) => entry.windowKey === parentKey)?.claims[0]
      ?.kind
    if (parentKind === 'bot') {
      return t('window.workspaceHeader.moveBackToBot', 'Move back to bot window')
    }
    if (parentKind === 'project') {
      return t('window.workspaceHeader.moveBackToProject', 'Move back to project window')
    }
    const parentLabel = formatWindowLabel(parentKey, snapshot, t)
    return t('window.tabHeader.moveBackTo', 'Move back to {{window}}', { window: parentLabel })
  }, [
    claim,
    folderWorkspaces,
    projectOrBot,
    ref,
    snapshot,
    t,
    tabWindow,
    worktreeLineageById,
    worktreesByRepo
  ])
}
