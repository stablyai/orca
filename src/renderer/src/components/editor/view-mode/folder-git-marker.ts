import { useEffect, useEffectEvent, useMemo } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { FOLDER_WORKSPACE_PATH_STATUS_TTL_MS } from '../../../../../shared/folder-workspaces/folder-workspace-path-status'
import type { AppState } from '@/store/types'
import { readFolderWorkspacePathStatus } from '@/store/folder-workspaces/folder-workspace-path-status-read'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId
} from '@/runtime/rpc/targets/runtime-client-target'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { canUseChangesModeForFile } from './editor-panel-file-mode'

type FolderGitMarker = { key: string; path: string; runtimeEnvironmentId: string | null }

// Why a separate store: catalog changes wipe folderWorkspacePathStatuses, and a wipe must not
// flip open Changes to Edit.
const folderGitMarkerStore = createStore<Readonly<Record<string, boolean>>>(() => ({}))

/** The tab's Changes root, with its trailing separator, when it belongs to a folder workspace. */
export function folderGitRoot(file: OpenFile): string | null {
  if (parseWorkspaceKey(file.worktreeId)?.type !== 'folder' || !canUseChangesModeForFile(file)) {
    return null
  }
  // Changes runs Git at the tab's relative-path root, even when Source Control lists a nested repo.
  return file.filePath.slice(0, -file.relativePath.length)
}

function resolveFolderGitMarker(
  state: AppState,
  file: OpenFile,
  root: string | null
): FolderGitMarker | null {
  if (root === null) {
    return null
  }
  let context: ReturnType<typeof getEditorFileReadContext>
  try {
    context = getEditorFileReadContext(state, file, root)
  } catch {
    // An unresolved owner leaves Changes to the diff loader, which reports it.
    return null
  }
  // Path status cannot stat an SSH host's filesystem.
  if (context.expectedSshTargetId) {
    return null
  }
  const path = `${root}.git`
  return {
    key: `${getRuntimeTargetHostId(context.target)}\0${path}`,
    path,
    runtimeEnvironmentId: runtimeTargetEnvironmentId(context.target)
  }
}

function resolveCurrentFolderGitMarker(
  file: OpenFile,
  root: string | null
): FolderGitMarker | null {
  return resolveFolderGitMarker(useAppStore.getState(), file, root)
}

export function isFolderGitMarkerMissing(state: AppState, file: OpenFile): boolean {
  const marker = resolveFolderGitMarker(state, file, folderGitRoot(file))
  return marker !== null && folderGitMarkerStore.getState()[marker.key] === false
}

const generation = createStore<number>(() => 0)
const freshUntil = new Map<string, number>()
const pending = new Set<string>()
let observing = false

function invalidateMarkers(): void {
  freshUntil.clear()
  pending.clear()
  generation.setState((value) => value + 1)
}

function observeMarkerChanges(): void {
  if (observing) {
    return
  }
  observing = true
  // The cache outlives editor panels, including while a terminal owns the group.
  subscribeAppStoreKeys(['folderWorkspacePathStatuses'], () => {
    if (Object.keys(useAppStore.getState().folderWorkspacePathStatuses).length === 0) {
      invalidateMarkers()
    }
  })
  window.addEventListener('focus', invalidateMarkers)
}

async function readFolderGitMarker(marker: FolderGitMarker): Promise<void> {
  if (pending.has(marker.key)) {
    return
  }
  const started = generation.getState()
  pending.add(marker.key)
  const status = await readFolderWorkspacePathStatus(
    { scope: 'path', path: marker.path },
    marker.runtimeEnvironmentId
  ).catch(() => null)
  if (started !== generation.getState()) {
    return
  }
  pending.delete(marker.key)
  // Linked worktrees have a .git file, reported as not-directory.
  const present = status?.exists === true || status?.reason === 'not-directory'
  // Unavailable or failed probes keep the last known result.
  if (!present && status?.reason !== 'missing') {
    return
  }
  freshUntil.set(marker.key, Date.now() + FOLDER_WORKSPACE_PATH_STATUS_TTL_MS)
  if (folderGitMarkerStore.getState()[marker.key] !== present) {
    folderGitMarkerStore.setState({ [marker.key]: present })
  }
}

/** False only once a probe confirms the tab's folder root has no `.git`. */
export function useFolderGitMarkerPresent(
  file: OpenFile | null,
  isVisible: boolean
): boolean | undefined {
  const root = file ? folderGitRoot(file) : null
  // An owner that has not hydrated yet resolves to null, which keeps Changes available as before.
  const marker = useMemo(
    () => (file ? resolveCurrentFolderGitMarker(file, root) : null),
    [file, root]
  )
  const markerKey = marker?.key
  const revision = useStore(generation, (value) => (markerKey && isVisible ? value : null))
  const probe = useEffectEvent((): void => {
    if (marker && (freshUntil.get(marker.key) ?? 0) <= Date.now()) {
      void readFolderGitMarker(marker)
    }
  })
  useEffect(() => {
    if (!markerKey || revision === null) {
      return
    }
    observeMarkerChanges()
    const remaining = (freshUntil.get(markerKey) ?? 0) - Date.now()
    if (remaining <= 0) {
      probe()
      return
    }
    // A suppressed reveal still catches external git init if the editor stays open.
    const timer = window.setTimeout(probe, remaining)
    return () => window.clearTimeout(timer)
  }, [markerKey, revision])
  return useStore(folderGitMarkerStore, (markers) => (markerKey ? markers[markerKey] : undefined))
}
