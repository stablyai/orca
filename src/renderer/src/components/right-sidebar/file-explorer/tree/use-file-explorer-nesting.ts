import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { joinPath } from '@/lib/path'
import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../../../../shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import {
  parseFileNestingConfig,
  type FileNestingConfig
} from '../../../../../../shared/file-listing/file-nesting'
import {
  getFileExplorerOperationRoute,
  type FileExplorerOperationRoute
} from '../navigation/file-explorer-operation-owner'
import type { DirCache } from './file-explorer-types'
import type { FileExplorerNesting } from './file-explorer-nested-rows'

const SETTINGS_RELATIVE_PATH = '.vscode/settings.json'

function changesSettingsFile(payload: FsChangedPayload, worktreePath: string): boolean {
  if (
    normalizeRuntimePathForComparison(payload.worktreePath) !==
    normalizeRuntimePathForComparison(worktreePath)
  ) {
    return false
  }
  const watched = [
    joinPath(worktreePath, '.vscode'),
    joinPath(worktreePath, SETTINGS_RELATIVE_PATH)
  ].map(normalizeRuntimePathForComparison)
  return payload.events.some(
    (event) =>
      event.kind === 'overflow' ||
      [event.absolutePath, event.oldAbsolutePath].some(
        (path) => path !== undefined && watched.includes(normalizeRuntimePathForComparison(path))
      )
  )
}

/** Remote filesystems are assumed case-sensitive unless their paths are Windows ones. */
function isCaseInsensitiveWorkspace(
  worktreePath: string,
  route: FileExplorerOperationRoute
): boolean {
  if (isWindowsAbsolutePathLike(worktreePath)) {
    return !isWslUncPath(worktreePath)
  }
  return route.target.kind === 'local' && !route.connectionId && navigator.userAgent.includes('Mac')
}

/** A complete workspace-root listing without .vscode spares a doomed read, remote ones included. */
function listingRulesOutSettings(listing: DirCache): boolean {
  return (
    !listing.more &&
    listing.children.length > 0 &&
    listing.children.every(
      (child) => child.name.toLowerCase() !== '.vscode' && !/[\\/]/.test(child.relativePath)
    )
  )
}

async function readNestingConfig(
  worktreeId: string,
  worktreePath: string,
  listing: DirCache
): Promise<(FileNestingConfig & { caseInsensitive: boolean }) | null> {
  const route = listing.operationOwner && getFileExplorerOperationRoute(listing.operationOwner)
  if (!route || listingRulesOutSettings(listing)) {
    return null
  }
  try {
    const file = await readRuntimeFileContent({
      target: route.target,
      connectionId: route.connectionId,
      worktreeId,
      filePath: joinPath(worktreePath, SETTINGS_RELATIVE_PATH),
      relativePath: SETTINGS_RELATIVE_PATH
    })
    const config = file.isBinary ? null : parseFileNestingConfig(file.content)
    return config && { ...config, caseInsensitive: isCaseInsensitiveWorkspace(worktreePath, route) }
  } catch {
    // Most workspaces have no settings file.
    return null
  }
}

/** File nesting as the workspace's .vscode/settings.json asks for it, read on the owning host. */
export function useFileExplorerNesting(
  worktreeId: string | null,
  worktreePath: string | null,
  listing: DirCache | undefined
): FileExplorerNesting | null {
  const [revision, setRevision] = useState(0)
  const [loaded, setLoaded] = useState<{ key: string; json: string } | null>(null)
  const toggledPaths = useAppStore((s) =>
    worktreeId ? s.toggledFileNestsByWorktree[worktreeId] : undefined
  )
  const key = worktreeId && worktreePath ? `${worktreeId}\n${worktreePath}` : null

  useEffect(() => {
    if (!worktreePath) {
      return
    }
    const handlePayload = (payload: FsChangedPayload): void => {
      if (changesSettingsFile(payload, worktreePath)) {
        setRevision((current) => current + 1)
      }
    }
    const handleEvent = (event: WindowEventMap[typeof ORCA_WORKTREE_FILE_CHANGE_EVENT]): void =>
      handlePayload(event.detail.payload)
    const unsubscribe = window.api.fs.onFsChanged(handlePayload)
    window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleEvent)
    return () => {
      unsubscribe()
      window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, handleEvent)
    }
  }, [worktreePath])

  // A new root listing covers manual refresh and a .vscode folder appearing.
  useEffect(() => {
    if (!key || !worktreeId || !worktreePath || !listing) {
      return
    }
    let stale = false
    void readNestingConfig(worktreeId, worktreePath, listing).then((config) => {
      if (!stale) {
        setLoaded({ key, json: JSON.stringify(config) })
      }
    })
    return () => {
      stale = true
    }
  }, [key, worktreeId, worktreePath, listing, revision])

  // Keyed by content so an unchanged reread does not rebuild the tree.
  const json = loaded && loaded.key === key ? loaded.json : null
  return useMemo(() => {
    const config: Omit<FileExplorerNesting, 'toggledPaths'> | null = json ? JSON.parse(json) : null
    return config && { ...config, toggledPaths }
  }, [json, toggledPaths])
}
