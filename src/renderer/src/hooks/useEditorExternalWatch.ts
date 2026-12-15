import { useSourceControlWatchConsumers } from '../components/editor/external-changes/watching/source-control-watch-consumers'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectVisibleDocumentWatches } from '../components/editor/external-changes/watching/editor-local-document-watch-targets'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { subscribeEditorRuntimeFileWatch } from '../components/editor/external-changes/watching/editor-runtime-file-watch'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import type { FsChangedPayload } from '../../../shared/file-watch/filesystem-change-event'
import {
  getEditorExternalWatchTargetKey,
  selectEditorExternalWatchTargets,
  type EditorExternalWatchTarget
} from '../components/editor/external-changes/watching/editor-external-watch-targets'
import { markWorktreeCatchUpPayload } from '../runtime/files/watching/worktree-file-change-event'
import { buildEditorExternalWatchEventHandler } from '../components/editor/external-changes/watching/editor-external-watch-event-reconciliation'
import { verifyLatchedEditorMoveDestinations } from '../components/editor/external-changes/watching/editor-external-watch-disk-verification'
import {
  acquireWatchRoot,
  refreshDeferredWatchRoot,
  releaseAllWatchRoots,
  releaseWatchRoot,
  type HeldWatchRoots
} from '../components/editor/external-changes/watching/editor-external-watch-local-roots'
import { SymlinkedTabFolderWatches } from '../components/editor/external-changes/watching/editor-external-watch-symlink-folders'
import { selectLocalTabFoldersKey } from '../components/editor/external-changes/watching/editor-external-watch-tab-folders-key'
import { SymlinkedTabFiles } from '../components/editor/external-changes/watching/editor-external-watch-symlink-files'

type FsChangedHandler = (
  payload: FsChangedPayload,
  runtimeEnvironmentId?: string | null,
  onlyTarget?: EditorExternalWatchTarget
) => void

function warnExternalWatchFailure(target: EditorExternalWatchTarget, err: unknown): void {
  console.warn('[filesystem-watch] failed to watch worktree', {
    worktreeId: target.worktreeId,
    worktreePath: target.worktreePath,
    documentPath: target.documentPath,
    connectionId: target.connectionId,
    error: err instanceof Error ? err.message : String(err)
  })
}

export function useEditorExternalWatch(): void {
  const sectionTargets = useSourceControlWatchConsumers()
  const snapshot = useAppStore(
    useCallback(
      (state) => selectEditorExternalWatchTargets(state, sectionTargets),
      [sectionTargets]
    )
  )
  // Ownership changes outside the app store also change floating panel visibility.
  useWindowOwnershipIndex()
  const documents = useAppStoreFields(
    [
      'openFiles',
      'worktreesByRepo',
      'repos',
      'folderWorkspaces',
      'projectGroups',
      'activeWorktreeId',
      'lastVisitedAtByWorktreeId',
      'groupsByWorktree',
      'unifiedTabsByWorktree',
      'settings',
      'floatingWorkspacePanelOpen',
      'floatingWorkspaceEnabledForWindow'
    ],
    (state) => selectVisibleDocumentWatches(state, sectionTargets)
  )
  const documentsRef = useRef(new Map<string, EditorExternalWatchTarget>())
  const targetsRef = useRef<EditorExternalWatchTarget[]>([])
  const unwatchedTargetKeysRef = useRef<ReadonlySet<string>>(new Set())
  const remoteWatchUnsubsRef = useRef(new Map<string, () => void>())
  const heldWatchRootsRef = useRef<HeldWatchRoots>(new Map())
  const fsChangedHandlerRef = useRef<FsChangedHandler | null>(null)
  const [symlinkedFolders] = useState(() => new SymlinkedTabFolderWatches(warnExternalWatchFailure))
  const tabFoldersKey = useAppStoreFields(
    ['openFiles'],
    useCallback(
      (state) => selectLocalTabFoldersKey(state.openFiles, snapshot.targets),
      [snapshot.targets]
    )
  )
  const [symlinkedFiles] = useState(() => new SymlinkedTabFiles())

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

  // Why: runs after the target diff so targetsRef holds the targets these folders belong to.
  useEffect(() => {
    symlinkedFolders.sync(tabFoldersKey, targetsRef.current, heldWatchRootsRef.current)
  }, [symlinkedFolders, tabFoldersKey])

  // Why a store subscription, not a selector: most open-files updates open no tab, and then this costs one lookup per tab.
  useEffect(() => {
    symlinkedFiles.sync(useAppStore.getState().openFiles, snapshot.targets)
    return useAppStore.subscribe((state, previous) => {
      if (state.openFiles !== previous.openFiles) {
        symlinkedFiles.sync(state.openFiles, snapshot.targets)
      }
    })
  }, [symlinkedFiles, snapshot])

  useEffect(() => {
    const previous = documentsRef.current
    const current = new Map<string, EditorExternalWatchTarget>()
    for (const [key, target] of documents) {
      current.set(key, previous.get(key) ?? { ...target })
    }
    documentsRef.current = current
    for (const [key, target] of current) {
      if (previous.has(key)) {
        continue
      }
      const installed = acquireWatchRoot(heldWatchRootsRef.current, target, (error) =>
        warnExternalWatchFailure(target, error)
      )
      void installed.then(() => {
        if (documentsRef.current.get(key) !== target) {
          return
        }
        fsChangedHandlerRef.current?.(
          {
            worktreePath: target.worktreePath,
            documentPath: target.documentPath,
            events: [{ kind: 'overflow', absolutePath: target.documentPath! }],
            resync: true
          },
          null,
          target
        )
      })
    }
    for (const [key, target] of previous) {
      if (!current.has(key)) {
        releaseWatchRoot(heldWatchRootsRef.current, target)
      }
    }
  }, [documents])

  // Why: one stable fs:changed listener prevents target-key changes from opening an event-loss gap.
  useEffect(() => {
    const remoteWatchUnsubs = remoteWatchUnsubsRef.current
    const heldWatchRoots = heldWatchRootsRef.current
    const { handleFsChanged, dispose } = buildEditorExternalWatchEventHandler(
      (worktreePath, runtimeEnvironmentId, connectionId, documentPath) => [
        ...(documentPath ? Array.from(documentsRef.current.values()) : targetsRef.current).filter(
          (target) =>
            normalizeRuntimePathForComparison(target.documentPath ?? target.worktreePath) ===
              normalizeRuntimePathForComparison(documentPath ?? worktreePath) &&
            target.runtimeEnvironmentId === runtimeEnvironmentId &&
            // Why: a local and an SSH root can share a path; runtime streams are already per host.
            (runtimeEnvironmentId !== null || target.connectionId === connectionId)
        ),
        // Why: a watched tab folder reports under its own path; its workspaces reconcile the events.
        ...(!documentPath && runtimeEnvironmentId === null
          ? symlinkedFolders.targetsFor(worktreePath, connectionId, heldWatchRoots)
          : [])
      ],
      (payload, runtimeEnvironmentId) =>
        payload.documentPath
          ? payload
          : symlinkedFiles.withLinkEvents(payload, runtimeEnvironmentId)
    )
    const onFsChanged = (payload: FsChangedPayload): void => {
      if (payload.resync && !payload.watchStillDown && !payload.connectionId) {
        // Why every local resync: main sends one after a deferred install lands, whoever holds that root.
        void refreshDeferredWatchRoot(
          heldWatchRoots,
          {
            worktreePath: payload.worktreePath,
            connectionId: undefined,
            documentPath: payload.documentPath
          },
          (error) => console.warn('[filesystem-watch] failed to rewatch deferred root', error)
        )?.then(
          () =>
            !payload.documentPath &&
            symlinkedFolders.noteSettled(payload.worktreePath, heldWatchRoots)
        )
      }
      handleFsChanged(payload, null)
    }
    const unsubscribe = window.api.fs.onFsChanged(onFsChanged, { includeDocumentWatches: true })
    fsChangedHandlerRef.current = handleFsChanged
    symlinkedFolders.routeHandOversTo((payload) => handleFsChanged(payload, null))

    return () => {
      unsubscribe()
      dispose()
      fsChangedHandlerRef.current = null
      symlinkedFolders.routeHandOversTo(undefined)
      for (const remoteUnsubscribe of remoteWatchUnsubs.values()) {
        remoteUnsubscribe()
      }
      remoteWatchUnsubs.clear()
      symlinkedFolders.clear()
      releaseAllWatchRoots(heldWatchRoots)
      documentsRef.current.clear()
      targetsRef.current = []
      unwatchedTargetKeysRef.current = new Set()
      // Why: module-scoped reload timers survive StrictMode's synthetic cleanup; a late reload dispatch is harmless.
    }
  }, [symlinkedFolders, symlinkedFiles])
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
