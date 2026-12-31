import { useEffect, useRef, useState } from 'react'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { decideFileExplorerReset } from '../navigation/file-explorer-reset'
import {
  fileExplorerTreeOwner,
  fileExplorerWorktreeSnapshotKey
} from '@/lib/files/explorer/file-explorer-worktree-snapshots'
import { decideExpandedDirLoad } from '../watching/file-explorer-stale-dir-cache'
import { clearFileExplorerUndoHistory } from '@/lib/files/explorer/fileExplorerUndoRedo'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import { fileExplorerDirDepth } from './file-explorer-dir-pages'
import { takeRecentWorkspaceSwitchWake } from '@/lib/workspace/activation/workspace-switch-user-act'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { subscribeWslDistroRunning } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { isFileExplorerRootFreshOrWaking } from './file-explorer-wake-reads'
import {
  wslBridgeOfflineRefusal,
  wslNotRunningRefusalDistro
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { useFileExplorerWorkspaceScope } from '../panel/file-explorer-workspace-context'

type UseFileExplorerTreeLoadEffectsParams = {
  /** The store worktree id, keying the user's own switches to this workspace. */
  workspaceKey: string | null
  visibleFilesWorktreePath: string | null
  displayRootPath?: string | null
  /** Open folders that are shown; `savedExpanded` also has those inside a closed parent. */
  expanded: Set<string>
  savedExpanded: ReadonlySet<string>
  dirCache: Record<string, DirCache>
  loadingDirPaths: ReadonlySet<string>
  rootError: string | null
  isDirStale: (dirPath: string) => boolean
  loadDir: (
    dirPath: string,
    depth: number,
    options?: { force?: boolean; wakeWslDistro?: boolean }
  ) => Promise<boolean>
  refreshReopenedDirs: (dirPaths: readonly string[], startAfter: Promise<unknown>) => Promise<void>
  refreshTree: () => Promise<unknown>
  resetAndLoad: (options?: { wakeWslDistro?: boolean }) => void
  resetSelection: () => void
  /** Clears the query when one worktree moves to a new path, never on a first load or switch. */
  clearNameFilter: () => void
}

export function useFileExplorerTreeLoadEffects({
  workspaceKey,
  visibleFilesWorktreePath,
  displayRootPath = visibleFilesWorktreePath,
  expanded,
  savedExpanded,
  dirCache,
  loadingDirPaths,
  rootError,
  isDirStale,
  loadDir,
  refreshReopenedDirs,
  refreshTree,
  resetAndLoad,
  resetSelection,
  clearNameFilter
}: UseFileExplorerTreeLoadEffectsParams): void {
  const explorerScope = useFileExplorerWorkspaceScope()
  const scopedHostId = explorerScope?.hostId
  const [completedStaleRefreshes, setCompletedStaleRefreshes] = useState(0)
  const staleRefreshRef = useRef<{
    worktreePath: string
    promise: Promise<unknown>
  } | null>(null)
  useEffect(() => {
    staleRefreshRef.current = null
    return () => {
      staleRefreshRef.current = null
    }
  }, [visibleFilesWorktreePath])
  const followSymlinks = useAppStoreKey(
    'settings',
    (settings) => settings?.followSymlinkedDirectories ?? false
  )
  const sshConnectedGeneration = useAppStoreKey('sshConnectedGeneration')

  const lastWorkspaceOwnerKeyRef = useRef<string | null>(null)
  const lastOwnerKeyRef = useRef<string | null>(null)
  const lastWorkspaceKeyRef = useRef<string | null>(null)
  useEffect(
    () => () => {
      lastWorkspaceOwnerKeyRef.current = null
      lastOwnerKeyRef.current = null
      lastWorkspaceKeyRef.current = null
    },
    []
  )
  useEffect(() => {
    // The hidden sidebar stays mounted for caches; avoid probing every clicked workspace while closed.
    // A policy flip while hidden stays pending, so the revealed tree relists once.
    if (!visibleFilesWorktreePath) {
      return
    }
    const workspace = fileExplorerWorktreeSnapshotKey(
      workspaceKey,
      visibleFilesWorktreePath,
      scopedHostId
    )
    const owner =
      fileExplorerTreeOwner(workspaceKey, visibleFilesWorktreePath, followSymlinks, scopedHostId)
        ?.key ?? workspace
    const decision = decideFileExplorerReset(
      { workspace: lastWorkspaceOwnerKeyRef.current, owner: lastOwnerKeyRef.current },
      { workspace, owner }
    )
    lastWorkspaceOwnerKeyRef.current = workspace
    lastOwnerKeyRef.current = owner
    const sameWorktree = lastWorkspaceKeyRef.current === workspaceKey
    lastWorkspaceKeyRef.current = workspaceKey
    if (decision.kind === 'none') {
      return
    }
    if (decision.kind === 'policy') {
      resetAndLoad()
      return
    }
    // Why: a query seeded by the same commit must survive. The search pane is keyed by worktree, so a
    // switch already opens the destination on its own draft or seed; only a new path under the same
    // worktree leaves an old query behind.
    if (!decision.firstLoad && sameWorktree) {
      clearNameFilter()
    }
    resetSelection()
    // Only the user's own switch here may start its stopped WSL distro, once per switch.
    const wake = workspaceKey !== null && takeRecentWorkspaceSwitchWake(workspaceKey, 'explorer')
    resetAndLoad(wake ? { wakeWslDistro: true } : undefined)
    clearFileExplorerUndoHistory()
  }, [visibleFilesWorktreePath, workspaceKey, scopedHostId, followSymlinks, resetSelection]) // eslint-disable-line react-hooks/exhaustive-deps

  // Retry prior errors after SSH providers register; explorer startup may precede connection readiness.
  const sshGenRef = useRef(sshConnectedGeneration)
  useEffect(() => {
    if (sshConnectedGeneration > sshGenRef.current) {
      sshGenRef.current = sshConnectedGeneration
      if (visibleFilesWorktreePath && rootError) {
        resetAndLoad()
      }
    }
  }, [sshConnectedGeneration, visibleFilesWorktreePath]) // eslint-disable-line react-hooks/exhaustive-deps

  // The same once the WSL bridge, offline until now, is back.
  const bridgeOffline = useAppStoreKey('wslBridgeOffline')
  const wasOfflineRef = useRef(bridgeOffline)
  useEffect(() => {
    const cameBack = wasOfflineRef.current && !bridgeOffline
    wasOfflineRef.current = bridgeOffline
    if (cameBack && visibleFilesWorktreePath && wslBridgeOfflineRefusal(rootError)) {
      resetAndLoad()
    }
  }, [bridgeOffline]) // eslint-disable-line react-hooks/exhaustive-deps

  // The same for a runtime host (WSL or SSH server): a relaunch can load before it answers.
  const runtimeEnvironmentId = useAppStoreFields(workspaceOwnerKeys, (s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, workspaceKey, scopedHostId)
  )
  const retryAfterContactRef = useRef(() => {})
  const retryOnDistroRunningRef = useRef<(distro: string | null) => void>(() => {})
  // Kept current from an effect, not render; the subscription below outlives renders.
  useEffect(() => {
    retryAfterContactRef.current = () => {
      if (visibleFilesWorktreePath && rootError) {
        resetAndLoad()
      }
    }
    retryOnDistroRunningRef.current = (distro) => {
      if (
        visibleFilesWorktreePath &&
        rootError &&
        explorerWaitsOnDistro(visibleFilesWorktreePath, rootError, distro) &&
        (distro === null || !isFileExplorerRootFreshOrWaking(visibleFilesWorktreePath))
      ) {
        resetAndLoad()
      }
    }
  }, [visibleFilesWorktreePath, rootError, resetAndLoad])
  useEffect(() => {
    if (!runtimeEnvironmentId) {
      return
    }
    return subscribeRuntimeHostContactRegained(runtimeEnvironmentId, () =>
      retryAfterContactRef.current()
    )
  }, [runtimeEnvironmentId])
  // A WSL distro that refused a read as stopped now runs, however it started: relist a failed root,
  // unless a user act's read of it is in flight or it just listed (Retry's result stands). A backend
  // restart always re-asks any refused root so the replacement backend arms its wait.
  useEffect(
    () => subscribeWslDistroRunning((distro) => retryOnDistroRunningRef.current(distro)),
    []
  )

  useEffect(() => {
    if (
      !visibleFilesWorktreePath ||
      !displayRootPath ||
      displayRootPath === visibleFilesWorktreePath ||
      dirCache[displayRootPath] ||
      loadingDirPaths.has(displayRootPath)
    ) {
      return
    }
    void loadDir(displayRootPath, fileExplorerDirDepth(visibleFilesWorktreePath, displayRootPath))
  }, [visibleFilesWorktreePath, displayRootPath, dirCache, loadingDirPaths, loadDir])

  // Only a folder expanded since the last run of this mount is the user acting: a mount, a
  // workspace switch or a host loss re-running this with the same folders must not wake WSL.
  const seenExpandedRef = useRef<{
    worktreePath: string | null
    dirs: ReadonlySet<string>
    saved: ReadonlySet<string>
  }>({ worktreePath: null, dirs: new Set(), saved: new Set() })
  useEffect(() => {
    if (!visibleFilesWorktreePath) {
      return
    }
    const seen = seenExpandedRef.current
    const sameWorkspace = seen.worktreePath === visibleFilesWorktreePath
    seenExpandedRef.current = {
      worktreePath: visibleFilesWorktreePath,
      dirs: new Set(expanded),
      saved: new Set(savedExpanded)
    }
    const openedReads: Promise<boolean>[] = []
    const reopened: string[] = []
    for (const dirPath of expanded) {
      // Refresh waves premark owned dirs; skip them to prevent unbounded duplicate loadDir fan-out.
      if (loadingDirPaths.has(dirPath)) {
        continue
      }
      // Collapsed caches are unverified after watcher overflow; only root/expanded dirs were refreshed.
      const stale = isDirStale(dirPath)
      // A deferred error gets one fresh read on expansion. Starting that read clears the mark.
      if (dirCache[dirPath]?.error && !stale) {
        continue
      }
      const decision = decideExpandedDirLoad(dirCache[dirPath], stale)
      if (decision === 'skip') {
        continue
      }
      const newlyShown = sameWorkspace && !seen.dirs.has(dirPath)
      if (newlyShown && seen.saved.has(dirPath)) {
        reopened.push(dirPath)
        continue
      }
      openedReads.push(
        loadDir(dirPath, fileExplorerDirDepth(visibleFilesWorktreePath, dirPath), {
          ...(newlyShown ? { wakeWslDistro: true } : {}),
          ...(decision === 'reload' ? { force: true } : {})
        })
      )
    }
    if (reopened.length > 0) {
      // The opened parent's read may be starting a stopped WSL distro that would refuse these.
      void refreshReopenedDirs(reopened, Promise.allSettled(openedReads))
    }
  }, [expanded, visibleFilesWorktreePath]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (
      !visibleFilesWorktreePath ||
      rootError ||
      loadingDirPaths.size > 0 ||
      staleRefreshRef.current?.worktreePath === visibleFilesWorktreePath ||
      !Array.from(expanded).some(
        (dirPath) => dirCache[dirPath] && !dirCache[dirPath].error && isDirStale(dirPath)
      )
    ) {
      return
    }
    // Reopening during an older read must retry after it drains, using the bounded refresh wave.
    const refresh = { worktreePath: visibleFilesWorktreePath, promise: refreshTree() }
    staleRefreshRef.current = refresh
    const finish = () => {
      if (staleRefreshRef.current === refresh) {
        staleRefreshRef.current = null
        setCompletedStaleRefreshes((count) => count + 1)
      }
    }
    void refresh.promise.then(finish, finish)
  }, [
    visibleFilesWorktreePath,
    rootError,
    loadingDirPaths,
    completedStaleRefreshes,
    expanded,
    dirCache,
    isDirStale,
    refreshTree
  ])
}

/** Only the distro that refused this root, or that it lives on, may reset its error (STA-25107). */
function explorerWaitsOnDistro(root: string, rootError: string, distro: string | null): boolean {
  const refused = wslNotRunningRefusalDistro(rootError)
  return distro === null
    ? refused !== null
    : refused === distro || parseWslUncPath(root)?.distro.toLowerCase() === distro
}
