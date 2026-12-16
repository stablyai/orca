import { useEffect, useEffectEvent, useMemo } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import { useAppStore } from '@/store'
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

export function isFolderGitMarkerMissing(state: AppState, file: OpenFile): boolean {
  const marker = resolveFolderGitMarker(state, file, folderGitRoot(file))
  return marker !== null && folderGitMarkerStore.getState()[marker.key] === false
}

const pendingFolderGitMarkerProbes = new Set<string>()

async function readFolderGitMarker(marker: FolderGitMarker): Promise<void> {
  const status = await readFolderWorkspacePathStatus(
    { scope: 'path', path: marker.path },
    marker.runtimeEnvironmentId
  ).catch(() => null)
  // Linked worktrees have a .git file, reported as not-directory.
  const present = status?.exists === true || status?.reason === 'not-directory'
  // Unavailable or failed probes keep the last known result.
  if (
    (present || status?.reason === 'missing') &&
    folderGitMarkerStore.getState()[marker.key] !== present
  ) {
    folderGitMarkerStore.setState({ [marker.key]: present })
  }
}

// A missing marker is rechecked on each reveal so `git init` restores Changes.
function probeFolderGitMarker(marker: FolderGitMarker): void {
  if (
    folderGitMarkerStore.getState()[marker.key] === true ||
    pendingFolderGitMarkerProbes.has(marker.key)
  ) {
    return
  }
  pendingFolderGitMarkerProbes.add(marker.key)
  void readFolderGitMarker(marker).finally(() => pendingFolderGitMarkerProbes.delete(marker.key))
}

/** False only once a probe confirms the tab's folder root has no `.git`. */
export function useFolderGitMarkerPresent(
  file: OpenFile | null,
  isVisible: boolean
): boolean | undefined {
  const root = file ? folderGitRoot(file) : null
  const fileId = file?.id
  const runtimeEnvironmentId = file?.runtimeEnvironmentId
  const operationProvenance = file?.operationProvenance
  const marker = useMemo(
    () => (file ? resolveFolderGitMarker(useAppStore.getState(), file, root) : null),
    // Why isVisible: a tab restored before its owner hydrates resolves again on reveal.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- these are the tab fields that decide its owner and root.
    [fileId, root, runtimeEnvironmentId, operationProvenance, isVisible]
  )
  const markerKey = marker?.key
  const probe = useEffectEvent((): void => {
    if (marker) {
      probeFolderGitMarker(marker)
    }
  })
  // Tabs sharing a root share a key, so switching between them does not re-stat a missing marker.
  useEffect(() => {
    if (isVisible && markerKey) {
      probe()
    }
  }, [isVisible, markerKey])
  return useStore(folderGitMarkerStore, (markers) => (markerKey ? markers[markerKey] : undefined))
}
