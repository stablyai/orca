// Renderer-side cache oracle gate and lazy open-file scan check (kept leaf-only to avoid store/runtime cycles).

import {
  ownWorkspaceEntries,
  ownWorkspaceKeys
} from '@/lib/workspace/ownership/own-workspace-entries'
import { e2eConfig } from '@/app-shell/startup/e2e-config'
import { unseenMovedText } from '@/store/slices/editor/hydration/moved-project-edits'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { AppState } from '@/store/types'
import type { LayoutFrameSlices } from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import type { LayoutFrameStoreState } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import {
  applyLayoutFrame,
  EMPTY_WORKSPACE_LAYOUT_CACHE,
  type WorkspaceLayoutCache
} from '@/store/workspace-layout/workspace-layout-cache'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import {
  diffJsonValues,
  diffStringSets,
  formatOracleMismatch,
  LAYOUT_CACHE_ORACLE_ENV,
  LayoutCacheOracleError,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'

/** Active only in e2e/test builds when explicitly enabled. */
export function isRendererLayoutCacheOracleEnabled(): boolean {
  if (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') {
    return false
  }
  if (e2eConfig.layoutCacheOracle) {
    return true
  }
  return typeof process !== 'undefined' && process.env?.[LAYOUT_CACHE_ORACLE_ENV] === '1'
}

export function failRendererLayoutCacheOracle(
  check: string,
  context: string,
  diffs: readonly string[]
): never {
  const message = formatOracleMismatch(check, context, diffs)
  console.error(message)
  if (typeof window !== 'undefined') {
    window.__orcaLayoutCacheOracleErrors ??= []
    window.__orcaLayoutCacheOracleErrors.push(message)
  }
  throw new LayoutCacheOracleError(message)
}

/** Verify lazy unframed editor-entity tracking matches an eager full-store scan. */
export function verifyOpenFilesLazyScan(
  state: LayoutFrameStoreState,
  built: LayoutFrameSlices,
  keys: readonly string[],
  actualFiles: readonly AppState['openFiles'][number][],
  pendingEntities: ReadonlySet<string>,
  isShownInAnotherWindow: (key: string) => boolean
): void {
  if (
    !isRendererLayoutCacheOracleEnabled() ||
    ownWorkspaceKeys(state.unifiedTabsByWorktree).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const keySet = new Set(keys)
  const builtFileIds = new Set(built.openFiles.map((file) => file.id))
  const heldFileIds = new Set(state.openFiles.map((file) => file.id))
  const editorEntities = (tabs: AppState['unifiedTabsByWorktree']): Set<string> =>
    new Set(
      keys.flatMap((key) =>
        (tabs[key] ?? []).flatMap((tab) =>
          isEditorTabContentType(tab.contentType) ? [tab.entityId] : []
        )
      )
    )
  const shown = editorEntities(state.unifiedTabsByWorktree)
  const stillShown = editorEntities(built.unifiedTabsByWorktree)
  const eagerUnframed = new Set<string>()
  for (const [key, tabs] of ownWorkspaceEntries(state.unifiedTabsByWorktree)) {
    if (!keySet.has(key)) {
      for (const tab of tabs) {
        if (isEditorTabContentType(tab.contentType)) {
          eagerUnframed.add(tab.entityId)
        }
      }
    }
  }
  const expectedFiles = [
    ...state.openFiles.filter(
      (file) =>
        builtFileIds.has(file.id) ||
        stillShown.has(file.id) ||
        pendingEntities.has(file.id) ||
        eagerUnframed.has(file.id) ||
        (!shown.has(file.id) &&
          (built.groupsByWorktree[file.worktreeId] === undefined ||
            unseenMovedText(file, state.editorDrafts) === undefined ||
            isShownInAnotherWindow(file.worktreeId)))
    ),
    ...built.openFiles.filter((file) => !heldFileIds.has(file.id))
  ]
  const diffs = diffJsonValues(
    'openFiles',
    actualFiles.map((file) => file.id),
    expectedFiles.map((file) => file.id)
  )
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle(
      'renderer-open-files-lazy-scan',
      `keys=[${keys.join(',')}]`,
      diffs
    )
  }
}

/** Verify incremental `shownOutside` lookup matches a fresh scan of every unframed workspace. */
export function verifyShownOutsideOracle<T extends { id: string }>(
  byWorkspace: Readonly<Record<string, readonly T[]>>,
  keys: readonly string[],
  id: string,
  actual: boolean
): void {
  if (
    !isRendererLayoutCacheOracleEnabled() ||
    ownWorkspaceKeys(byWorkspace).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const keySet = new Set(keys)
  let expected = false
  for (const [key, records] of ownWorkspaceEntries(byWorkspace)) {
    if (!keySet.has(key) && records.some((record) => record.id === id)) {
      expected = true
      break
    }
  }
  if (actual !== expected) {
    failRendererLayoutCacheOracle(
      'renderer-shown-outside-index',
      `id=${id},keys=[${keys.join(',')}]`,
      [`shownOutside(${id}): incremental ${String(actual)} != full ${String(expected)}`]
    )
  }
}

/** Verify incremental `shownEditorEntityOutside` lookup matches a fresh scan of every unframed workspace. */
export function verifyShownEditorEntityOutsideOracle(
  unifiedTabsByWorktree: Readonly<
    Record<string, readonly AppState['unifiedTabsByWorktree'][string][number][]>
  >,
  keys: readonly string[],
  entityId: string,
  actual: boolean
): void {
  if (
    !isRendererLayoutCacheOracleEnabled() ||
    ownWorkspaceKeys(unifiedTabsByWorktree).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const keySet = new Set(keys)
  let expected = false
  for (const [key, tabs] of ownWorkspaceEntries(unifiedTabsByWorktree)) {
    if (
      !keySet.has(key) &&
      tabs.some((tab) => isEditorTabContentType(tab.contentType) && tab.entityId === entityId)
    ) {
      expected = true
      break
    }
  }
  if (actual !== expected) {
    failRendererLayoutCacheOracle(
      'renderer-shown-editor-entity-outside-index',
      `entityId=${entityId},keys=[${keys.join(',')}]`,
      [
        `shownEditorEntityOutside(${entityId}): incremental ${String(actual)} != full ${String(expected)}`
      ]
    )
  }
}

/** Verify incremental `MutableWorkspaceLayoutCache.workspacesWithTabEntity` matches a full cache scan. */
export function verifyPaneTreeRedrawOwnersOracle(
  cache: WorkspaceLayoutCache,
  tabId: string,
  actualWorkspaces: readonly string[]
): void {
  if (
    !isRendererLayoutCacheOracleEnabled() ||
    Object.keys(cache).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const expectedWorkspaces: string[] = []
  for (const [key, layout] of Object.entries(cache)) {
    if (layout.tabs.some((tab) => tab.entityId === tabId)) {
      expectedWorkspaces.push(key)
    }
  }
  const diff = diffStringSets('workspaces', actualWorkspaces, expectedWorkspaces)
  if (diff) {
    failRendererLayoutCacheOracle('renderer-pane-tree-redraw-owners', `tabId=${tabId}`, [diff])
  }
}

/** Shadow pure-cache recompute oracle for `openWorkspaceLayoutFrameSync`; no-op unless oracle is enabled. */
export function createRendererLayoutCacheOracle(): {
  verify: (actual: WorkspaceLayoutCache, frame: WorkspaceLayoutChangeFrame) => void
  verifyTabEntityOwners: (
    cache: WorkspaceLayoutCache,
    tabId: string,
    actualWorkspaces: readonly string[]
  ) => void
} {
  let expected: WorkspaceLayoutCache | null = isRendererLayoutCacheOracleEnabled()
    ? EMPTY_WORKSPACE_LAYOUT_CACHE
    : null
  return {
    verify: (actual, frame) => {
      if (!isRendererLayoutCacheOracleEnabled()) {
        return
      }
      if (expected === null && frame.type === 'snapshot') {
        expected = EMPTY_WORKSPACE_LAYOUT_CACHE
      }
      if (expected === null) {
        return
      }
      expected = applyLayoutFrame(expected, frame)
      if (Object.keys(actual).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
        return
      }
      const diffs = diffJsonValues('layoutCache', actual, expected)
      if (diffs.length > 0) {
        failRendererLayoutCacheOracle(
          'renderer-layout-cache-parity',
          `receive:${frame.type}`,
          diffs
        )
      }
    },
    verifyTabEntityOwners: (cache, tabId, actualWorkspaces) => {
      verifyPaneTreeRedrawOwnersOracle(cache, tabId, actualWorkspaces)
    }
  }
}
