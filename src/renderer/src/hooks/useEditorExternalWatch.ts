import { useSourceControlWatchConsumers } from '@/lib/editor/external-changes/watching/source-control-watch-consumers'
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { subscribeEditorRuntimeFileWatch } from '@/lib/editor/external-changes/watching/editor-runtime-file-watch'
import type { FsChangedPayload } from '../../../shared/file-watch/filesystem-change-event'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  getEditorExternalWatchTargetKey,
  selectEditorExternalWatchTargets,
  type EditorExternalWatchTarget
} from '@/lib/editor/external-changes/watching/editor-external-watch-targets'
import {
  markWorktreeCatchUpPayload,
  ORCA_WORKTREE_FILE_CHANGE_EVENT,
  type WorktreeFileChangeEventDetail
} from '../runtime/files/watching/worktree-file-change-event'
import { buildEditorExternalWatchEventHandler } from '../components/editor/external-changes/watching/editor-external-watch-event-reconciliation'
import { reconcileEditorTabsAfterOverflow } from '../components/editor/external-changes/watching/editor-external-watch-overflow'
import { verifyLatchedEditorMoveDestinations } from '../components/editor/external-changes/watching/editor-external-watch-disk-verification'
import {
  acquireWatchRoot,
  indexWatchTargetsByRoot,
  localWatchRoot,
  reacquireLocalWatchRoots,
  refreshDeferredWatchRoot,
  releaseAllWatchRoots,
  releaseWatchRoot,
  revalidateWatchRoot,
  watchRootStatus,
  watchTargetRootKey,
  type HeldWatchRoots,
  type WatchRootStatus
} from '@/lib/editor/external-changes/watching/editor-external-watch-local-roots'
import { SymlinkedTabFolderWatches } from '@/lib/editor/external-changes/watching/editor-external-watch-symlink-folders'
import { useExplorerLinkedFolders } from '@/lib/editor/external-changes/watching/explorer-linked-folders'
import {
  isFolderWatchNeeded,
  selectLocalTabFoldersKey
} from '@/lib/editor/external-changes/watching/editor-external-watch-tab-folders-key'
import { SymlinkedTabFiles } from '@/lib/editor/external-changes/watching/editor-external-watch-symlink-files'
import { selectVisibleFileWatchTargets } from '@/lib/editor/external-changes/watching/editor-visible-file-watch-targets'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { VisibleFileWatches } from '../components/editor/external-changes/watching/editor-visible-file-watches'
import { parentDirForWatchPath } from '@/lib/files/explorer/file-explorer-watch-path'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

/** Consumers on the raw IPC bus never see a catch-up this window makes up itself. */
function announceLocalCatchUp(payload: FsChangedPayload): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent<WorktreeFileChangeEventDetail>(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
        detail: { payload: markWorktreeCatchUpPayload(payload), runtimeEnvironmentId: null }
      })
    )
  }
}

type FsChangedHandler = (
  payload: FsChangedPayload,
  runtimeEnvironmentId?: string | null,
  onlyTarget?: EditorExternalWatchTarget
) => void

function warnExternalWatchFailure(target: EditorExternalWatchTarget, err: unknown): void {
  console.warn('[filesystem-watch] failed to watch worktree', {
    worktreeId: target.worktreeId,
    worktreePath: target.worktreePath,
    connectionId: target.connectionId,
    error: errorMessage(err)
  })
}

/** A fresh request has no size limit; a link only the Explorer shows is left for it to release. */
function rewatchLargeLinkIfNeeded(
  worktreePath: string,
  targets: readonly EditorExternalWatchTarget[],
  heldWatchRoots: HeldWatchRoots
): Promise<WatchRootStatus | undefined> | undefined {
  if (!isFolderWatchNeeded(worktreePath, targets, useAppStore.getState().openFiles)) {
    return undefined
  }
  const root = localWatchRoot(worktreePath)
  return revalidateWatchRoot(heldWatchRoots, root, (error) =>
    console.warn('[filesystem-watch] failed to rewatch large linked folder', error)
  )?.then(() => watchRootStatus(heldWatchRoots, root))
}

export function useEditorExternalWatch(): void {
  const sectionTargets = useSourceControlWatchConsumers()
  const snapshot = useAppStore(
    useCallback(
      (state) => selectEditorExternalWatchTargets(state, sectionTargets),
      [sectionTargets]
    )
  )
  const targetsRef = useRef<EditorExternalWatchTarget[]>([])
  const targetsByRootRef = useRef<Map<string, EditorExternalWatchTarget[]>>(new Map())
  const unwatchedTargetKeysRef = useRef<ReadonlySet<string>>(new Set())
  const remoteWatchUnsubsRef = useRef(new Map<string, () => void>())
  const heldWatchRootsRef = useRef<HeldWatchRoots>(new Map())
  const fsChangedHandlerRef = useRef<FsChangedHandler | null>(null)
  const fileWatchesRef = useRef<VisibleFileWatches | null>(null)
  // Why: a link found later may already report a tab's changes, so the file watches re-select.
  const [linkCoverageVersion, noteLinkResolved] = useReducer((version: number) => version + 1, 0)
  const [symlinkedFolders] = useState(
    () => new SymlinkedTabFolderWatches(warnExternalWatchFailure, noteLinkResolved)
  )
  const explorerLinks = useExplorerLinkedFolders()
  const watchedExplorerLinksRef = useRef<ReadonlySet<string>>(new Set())
  const tabFoldersKey = useAppStoreFields(
    ['openFiles'],
    useCallback(
      (state) => selectLocalTabFoldersKey(state.openFiles, snapshot.targets, explorerLinks),
      [snapshot.targets, explorerLinks]
    )
  )
  const [symlinkedFiles] = useState(() => new SymlinkedTabFiles(noteLinkResolved))
  const isLinkWatched = useCallback(
    (file: OpenFile) =>
      symlinkedFiles.watchesTab(file.id) ||
      symlinkedFolders.watchesFolder(file.worktreeId, parentDirForWatchPath(file.filePath)),
    [symlinkedFiles, symlinkedFolders]
  )
  // Why: which window owns the floating panel lives outside the store and changes what is on screen.
  useWindowOwnershipIndex()
  const visibleFileTargets = useAppStoreFields(
    [
      ...workspaceOwnerKeys,
      'openFiles',
      'groupsByWorktree',
      'unifiedTabsByWorktree',
      'floatingWorkspacePanelOpen',
      'floatingWorkspaceEnabledForWindow'
    ],
    useCallback(
      (state) => selectVisibleFileWatchTargets(state, isLinkWatched, linkCoverageVersion),
      [isLinkWatched, linkCoverageVersion]
    )
  )

  // Why: one stable fs:changed listener prevents target-key changes from opening an event-loss gap.
  // Why first: a runtime watch ready at mount resyncs synchronously, so its handler must already exist.
  useEffect(() => {
    const remoteWatchUnsubs = remoteWatchUnsubsRef.current
    const heldWatchRoots = heldWatchRootsRef.current
    const findTargets = (
      worktreePath: string,
      runtimeEnvironmentId: string | null,
      connectionId: string | undefined
    ): EditorExternalWatchTarget[] => {
      const direct =
        targetsByRootRef.current.get(
          watchTargetRootKey(worktreePath, runtimeEnvironmentId, connectionId)
        ) ?? []
      if (runtimeEnvironmentId !== null) {
        return direct
      }
      // Why: a watched tab folder reports under its own path; its workspaces reconcile the events.
      const linked = symlinkedFolders.targetsFor(worktreePath, connectionId, heldWatchRoots)
      return linked.length > 0 ? [...direct, ...linked] : direct
    }
    const { handleFsChanged, reconcileFileWatch, dispose } = buildEditorExternalWatchEventHandler(
      findTargets,
      (payload, runtimeEnvironmentId) =>
        symlinkedFiles.withLinkEvents(payload, runtimeEnvironmentId)
    )
    const catchUpAfterReacquire = (worktreePath: string, status?: WatchRootStatus): void => {
      symlinkedFolders.noteSettled(worktreePath, heldWatchRoots)
      if (status !== 'watching') {
        return
      }
      const targets = findTargets(worktreePath, null, undefined)
      if (targets.length === 0) {
        return
      }
      const payload = markWorktreeCatchUpPayload({
        worktreePath,
        events: [{ kind: 'overflow', absolutePath: worktreePath }],
        resync: true
      })
      announceLocalCatchUp(payload)
      symlinkedFiles.withLinkEvents(payload, null)
      for (const target of targets) {
        reconcileEditorTabsAfterOverflow(target, true)
      }
    }
    const unsubscribe = window.api.fs.onFsChanged((payload) => {
      if (payload.resync && !payload.watchStillDown && !payload.connectionId) {
        // Why every local resync: main sends one after a deferred install lands, whoever holds that root.
        void refreshDeferredWatchRoot(
          heldWatchRoots,
          { worktreePath: payload.worktreePath, connectionId: undefined },
          (error) => console.warn('[filesystem-watch] failed to rewatch deferred root', error)
        )?.then(() => symlinkedFolders.noteSettled(payload.worktreePath, heldWatchRoots))
      }
      if (payload.linkTooLarge) {
        const { worktreePath } = payload
        const targets = findTargets(worktreePath, null, undefined)
        void rewatchLargeLinkIfNeeded(worktreePath, targets, heldWatchRoots)?.then((status) =>
          catchUpAfterReacquire(worktreePath, status)
        )
      }
      handleFsChanged(payload, null)
    })
    fsChangedHandlerRef.current = handleFsChanged
    symlinkedFolders.routeHandOversTo((payload) => handleFsChanged(payload, null))
    const fileWatches = new VisibleFileWatches(reconcileFileWatch)
    fileWatchesRef.current = fileWatches
    const unsubscribeBackendReady = window.api?.agentStatus?.onBackendReady?.(() => {
      reacquireLocalWatchRoots(
        heldWatchRoots,
        (worktreePath, error) =>
          console.warn('[filesystem-watch] failed to rewatch worktree after backend restart', {
            worktreePath,
            error: errorMessage(error)
          }),
        catchUpAfterReacquire
      )
      fileWatches.reacquire()
    })

    return () => {
      unsubscribeBackendReady?.()
      unsubscribe()
      fileWatches.dispose()
      fileWatchesRef.current = null
      dispose()
      fsChangedHandlerRef.current = null
      symlinkedFolders.routeHandOversTo(undefined)
      for (const remoteUnsubscribe of remoteWatchUnsubs.values()) {
        remoteUnsubscribe()
      }
      remoteWatchUnsubs.clear()
      symlinkedFolders.clear()
      releaseAllWatchRoots(heldWatchRoots)
      targetsRef.current = []
      targetsByRootRef.current = new Map()
      unwatchedTargetKeysRef.current = new Set()
      // Why: module-scoped reload timers survive StrictMode's synthetic cleanup; a late reload dispatch is harmless.
    }
  }, [symlinkedFolders, symlinkedFiles])

  // Why: diff targets so unchanged worktrees keep their subscription; full teardown on every store change drops events in the gap.
  useEffect(() => {
    const nextTargets = snapshot.targets
    const previousUnwatchedKeys = unwatchedTargetKeysRef.current
    unwatchedTargetKeysRef.current = snapshot.unwatchedTargetKeys
    const previousTargets = targetsRef.current
    const previousKeys = new Set(previousTargets.map(getEditorExternalWatchTargetKey))
    const nextKeys = new Set(nextTargets.map(getEditorExternalWatchTargetKey))
    const removed = previousTargets.filter(
      (target) => !nextKeys.has(getEditorExternalWatchTargetKey(target))
    )
    const added = nextTargets.filter(
      (target) => !previousKeys.has(getEditorExternalWatchTargetKey(target))
    )

    // Why: publish first — a runtime stream that is already ready resyncs synchronously and must find its target.
    targetsRef.current = nextTargets
    targetsByRootRef.current = indexWatchTargetsByRoot(nextTargets)
    // Why: acquire before release so a root shared by an added and a removed target is never dropped in between.
    for (const target of added) {
      // Overflow-resync missed changes through the normal pipeline, scoped to this target.
      const resync = (): void => {
        fsChangedHandlerRef.current?.(
          markWorktreeCatchUpPayload({
            worktreePath: target.worktreePath,
            events: [{ kind: 'overflow', absolutePath: target.worktreePath }],
            connectionId: target.connectionId,
            resync: true
          }),
          target.runtimeEnvironmentId,
          target
        )
      }
      if (target.runtimeEnvironmentId) {
        // Why: the remote watch decides when to resync (each host watcher install and each recovery).
        subscribeRuntimeTarget(target, remoteWatchUnsubsRef.current, fsChangedHandlerRef, resync)
        continue
      }
      const installed = acquireWatchRoot(heldWatchRootsRef.current, target, (err) => {
        // Provider disappearance must report watch failure without uncaught renderer rejection.
        warnExternalWatchFailure(target, err)
      })
      // Why: this request may be a retry of a root a symlinked tab folder shares; its outcome can free an outer watch.
      void installed.then(() =>
        symlinkedFolders.noteSettled(target.worktreePath, heldWatchRootsRef.current)
      )
      // After reacquiring trimmed background watches, catch up on changes made while unwatched.
      if (previousUnwatchedKeys.has(getEditorExternalWatchTargetKey(target))) {
        void installed.then(resync)
      }
    }
    for (const target of removed) {
      const key = getEditorExternalWatchTargetKey(target)
      const remoteUnsubscribe = remoteWatchUnsubsRef.current.get(key)
      if (remoteUnsubscribe) {
        remoteUnsubscribe()
        remoteWatchUnsubsRef.current.delete(key)
      } else {
        releaseWatchRoot(heldWatchRootsRef.current, target)
      }
    }
    // Why: final unmount cleanup owns teardown so target changes remain differential.
    // Why: the selector keeps the snapshot identity until a target or unwatched key changes.
  }, [snapshot, symlinkedFolders])

  useEffect(() => {
    fileWatchesRef.current?.sync(visibleFileTargets, useAppStore.getState().openFiles)
  }, [visibleFileTargets])

  // Why: runs after the target diff so targetsRef holds the targets these folders belong to.
  useEffect(() => {
    symlinkedFolders.sync(tabFoldersKey, targetsRef.current, heldWatchRootsRef.current)
  }, [symlinkedFolders, tabFoldersKey])

  // Changes made while a link was collapsed, or before its watch started, reached nobody.
  useEffect(() => {
    const watched = new Set<string>()
    for (const [worktreeId, links] of explorerLinks) {
      for (const link of links) {
        if (symlinkedFolders.watchesFolder(worktreeId, link)) {
          watched.add(link)
          if (!watchedExplorerLinksRef.current.has(link)) {
            announceLocalCatchUp({
              worktreePath: link,
              events: [{ kind: 'update', absolutePath: link, isDirectory: true }]
            })
          }
        }
      }
    }
    watchedExplorerLinksRef.current = watched
  }, [symlinkedFolders, explorerLinks, linkCoverageVersion])

  // Why a store subscription, not a selector: most open-files updates open no tab, and then this costs one lookup per tab.
  useEffect(() => {
    symlinkedFiles.sync(useAppStore.getState().openFiles, snapshot.targets)
    return useAppStore.subscribe((state, previous) => {
      if (state.openFiles !== previous.openFiles) {
        symlinkedFiles.sync(state.openFiles, snapshot.targets)
      }
    })
  }, [symlinkedFiles, snapshot])
}

/** Headless host so the watch chunk loads only once a watch target can exist. */
export function EditorExternalWatch(): null {
  useEditorExternalWatch()
  return null
}

function subscribeRuntimeTarget(
  target: EditorExternalWatchTarget,
  remoteWatchUnsubs: Map<string, () => void>,
  fsChangedHandlerRef: { current: FsChangedHandler | null },
  onCatchUp: () => void
): void {
  const runtimeEnvironmentId = target.runtimeEnvironmentId
  if (!runtimeEnvironmentId) {
    return
  }
  const key = getEditorExternalWatchTargetKey(target)
  remoteWatchUnsubs.set(
    key,
    subscribeEditorRuntimeFileWatch(
      { ...target, runtimeEnvironmentId },
      (payload) => fsChangedHandlerRef.current?.(payload, runtimeEnvironmentId),
      (error) => warnExternalWatchFailure(target, error),
      onCatchUp
    )
  )
}

export function verifyLatchedMoveDestinations(
  ...args: Parameters<typeof verifyLatchedEditorMoveDestinations>
): void {
  verifyLatchedEditorMoveDestinations(...args)
}
