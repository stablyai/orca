import {
  isCaseInsensitiveRuntimeRoot,
  isPathInsideOrEqual,
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../../../shared/file-access/cross-platform-path'
import { getLocalWindowsWslPathIdentity } from '../../../../../../shared/file-access/wsl-path-aliases'
import { externalChangePathKeyFor } from '@/store/slices/editor/buffers/editor-buffer-identity'
import {
  isLocalExecutionHost,
  isRepoOnCatalogHost
} from '../../../../../../shared/execution-host/execution-host'
import type { LocalFileAccess } from '../../../../../../shared/file-access/local-file-access'
import { capturePathExistence } from '../../../../../../shared/file-access/path-existence-batch'
import { isSafeLocalDocumentPathText } from '../../../../../../shared/file-access/windows-path-access'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { parentDirForWatchPath } from '@/components/right-sidebar/file-explorer/watching/file-explorer-watch-path'
import {
  editorTabFileAccess,
  isClientLocalReadOnlyTab,
  userNamedFileAccess
} from '@/lib/files/access/local-file-access'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import { hasIgnoredRecursiveWatchComponent } from './editor-external-watch-symlink-coverage'
import {
  getEditorExternalWatchTargetKey,
  getOpenFileWatchConsumer,
  resolveEditorExternalWatchTargetRows,
  type EditorExternalWatchTarget,
  type EditorExternalWatchTargetRows,
  type EditorExternalWatchTargetState
} from './editor-external-watch-target-rows'

export type LocalDocumentWatchCandidate = {
  fileId: string
  worktreeId: string
  floating: boolean
  target: EditorExternalWatchTarget
  key: string
}

const isLocalHost = (h?: string | null) => !h || isLocalExecutionHost(h)

function localOwnerRoot(rows: EditorExternalWatchTargetRows | null): string | null {
  if (!rows || rows.connectionId !== null) {
    return null
  }
  const { worktree: w, repo: r, folderWorkspace: f, projectGroup: g } = rows
  if (w) {
    return r &&
      isRepoOnCatalogHost(r) &&
      !w.runtimeOwnerEnvironmentId?.trim() &&
      isLocalHost(w.hostId)
      ? w.path
      : null
  }
  const groupOk = !g || (!g.connectionId?.trim() && isLocalHost(g.executionHostId))
  return f && !f.connectionId?.trim() && isLocalHost(f.executionHostId) && groupOk
    ? f.folderPath
    : null
}

/** Stage 1 (independent of group/tab visibility): filter local document candidates with per-pass owner-row memoization. */
export function collectLocalDocumentWatchCandidates(
  state: EditorExternalWatchTargetState
): LocalDocumentWatchCandidate[] {
  const candidates: LocalDocumentWatchCandidate[] = []
  const ownerRoots = new Map<string, string | null>()
  for (const file of state.openFiles) {
    if (
      (file.mode !== 'edit' && file.mode !== 'markdown-preview') ||
      isVirtualEditorFile(file) ||
      file.isUntitled ||
      file.liveTail === true ||
      file.externalSshTargetId?.trim() ||
      !isSafeLocalDocumentPathText(file.filePath)
    ) {
      continue
    }
    const consumer = getOpenFileWatchConsumer(file)
    const ro = isClientLocalReadOnlyTab(file)
    if (
      !ro &&
      (consumer.owner !== null ||
        (consumer.hostId !== null && !isLocalExecutionHost(consumer.hostId)))
    ) {
      continue
    }
    const floating = file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID
    let root: string | null = null
    if (!floating) {
      const cacheKey = `${file.worktreeId}\0${consumer.hostId ?? ''}`
      if (ownerRoots.has(cacheKey)) {
        root = ownerRoots.get(cacheKey)!
      } else {
        root = localOwnerRoot(
          resolveEditorExternalWatchTargetRows(state, file.worktreeId, consumer.hostId)
        )
        ownerRoots.set(cacheKey, root)
      }
    }
    if (!ro && !floating && root === null) {
      continue
    }
    if (
      root &&
      relativePathInsideRoot(root, file.filePath) &&
      !hasIgnoredRecursiveWatchComponent(file.filePath, root)
    ) {
      continue
    }
    const access =
      ro || floating || file.relativePath === file.filePath ? userNamedFileAccess() : undefined
    const target: EditorExternalWatchTarget = {
      worktreeId: file.worktreeId,
      worktreePath: parentDirForWatchPath(file.filePath),
      connectionId: undefined,
      runtimeEnvironmentId: null,
      documentPath: file.filePath,
      ...(access ? { access } : {})
    }
    candidates.push({
      fileId: file.id,
      worktreeId: file.worktreeId,
      floating,
      target,
      key: getEditorExternalWatchTargetKey(target)
    })
  }
  return candidates
}

export type DocumentVisibilityCacheInput = {
  floatingVisible: boolean
  buckets: readonly unknown[]
}

export function readDocumentVisibilityInputs(
  state: EditorExternalWatchTargetState,
  candidateWorktreeIds: readonly string[]
): DocumentVisibilityCacheInput {
  const floatingVisible = selectFloatingWorkspacePanelVisible({
    settings: state.settings,
    floatingWorkspacePanelOpen: state.floatingWorkspacePanelOpen === true,
    floatingWorkspaceEnabledForWindow: state.floatingWorkspaceEnabledForWindow
  })
  const buckets: unknown[] = [floatingVisible]
  for (const wtId of candidateWorktreeIds) {
    buckets.push(state.groupsByWorktree?.[wtId], state.unifiedTabsByWorktree?.[wtId])
  }
  return { floatingVisible, buckets }
}

/** Stage 2: resolve displayed group tabs only for eligible candidate worktrees in O(groups + tabs). */
export function applyLocalDocumentWatchVisibility(
  state: EditorExternalWatchTargetState,
  candidates: readonly LocalDocumentWatchCandidate[],
  watchEligibleIds: ReadonlySet<string>,
  floatingVisible: boolean,
  targetsByKey: Map<string, EditorExternalWatchTarget>,
  unwatchedKeys: Set<string>
): void {
  const displayed = new Map<string, ReadonlySet<string>>()
  const hidden = new Set<string>()
  const isDisplayed = (wtId: string, fileId: string): boolean => {
    let ids = displayed.get(wtId)
    if (!ids) {
      const tabs = state.unifiedTabsByWorktree?.[wtId]
      const groups = state.groupsByWorktree?.[wtId]
      const nextIds = new Set<string>()
      if (tabs?.length && groups?.length) {
        const tabsById = new Map<string, (typeof tabs)[number]>()
        for (const tab of tabs) {
          tabsById.set(tab.id, tab)
        }
        for (const group of groups) {
          if (!group.activeTabId) {
            continue
          }
          const tab = tabsById.get(group.activeTabId)
          if (tab && tab.groupId === group.id) {
            nextIds.add(tab.entityId)
          }
        }
      }
      ids = nextIds
      displayed.set(wtId, ids)
    }
    return ids.has(fileId)
  }
  for (const candidate of candidates) {
    if (
      (candidate.floating ? floatingVisible : watchEligibleIds.has(candidate.worktreeId)) &&
      isDisplayed(candidate.worktreeId, candidate.fileId)
    ) {
      const prev = targetsByKey.get(candidate.key)
      targetsByKey.set(
        candidate.key,
        prev?.access && !candidate.target.access ? prev : candidate.target
      )
    } else {
      hidden.add(candidate.key)
    }
  }
  for (const key of hidden) {
    if (!targetsByKey.has(key)) {
      unwatchedKeys.add(key)
    }
  }
}

export const formatLocalAccessScopeKey = (a: LocalFileAccess | undefined): string =>
  !a
    ? ''
    : 'documentPath' in a
      ? `${a.kind}:${normalizeRuntimePathForComparison(a.documentPath)}`
      : a.kind

export const buildEchoVerificationReadArgs = (
  state: AppState,
  target: Pick<EditorExternalWatchTarget, 'connectionId' | 'runtimeEnvironmentId'>,
  file: OpenFile,
  runtimeEnvironmentId: string | null
) => ({
  runtimeEnvironmentId,
  filePath: file.filePath,
  relativePath: file.relativePath,
  worktreeId: file.worktreeId,
  connectionId: target.connectionId,
  expectedExternalSshTargetId: file.externalSshTargetId,
  access: editorTabFileAccess(state, file)
})

export function matchesLocalWatchOverflowTarget(
  target: Pick<EditorExternalWatchTarget, 'worktreePath'> &
    Partial<
      Pick<
        EditorExternalWatchTarget,
        'connectionId' | 'runtimeEnvironmentId' | 'allowLocalWindowsWslAliases' | 'documentPath'
      >
    >,
  file: OpenFile
): boolean {
  if (!target.documentPath) {
    if (file.mode === 'diff') {
      return true
    }
    const insideRoot =
      isPathInsideOrEqual(target.worktreePath, file.filePath) ||
      (target.allowLocalWindowsWslAliases === true &&
        isPathInsideOrEqual(
          getLocalWindowsWslPathIdentity(target.worktreePath).aliasComparisonPath,
          getLocalWindowsWslPathIdentity(file.filePath).aliasComparisonPath
        ))
    if ((isClientLocalReadOnlyTab(file) && (target.connectionId || !insideRoot)) || !insideRoot) {
      return false
    }
    return target.connectionId || (target.runtimeEnvironmentId ?? null) !== null
      ? true
      : !hasIgnoredRecursiveWatchComponent(file.filePath, target.worktreePath)
  }
  if (file.mode !== 'edit' && file.mode !== 'markdown-preview') {
    return false
  }
  const dk = externalChangePathKeyFor(target.worktreePath)
  const fold = !isCaseInsensitiveRuntimeRoot(target.worktreePath) && !file.isDirty
  return (
    dk(file.filePath) === dk(target.documentPath) ||
    (fold &&
      normalizeRuntimePathForComparison(file.filePath) ===
        normalizeRuntimePathForComparison(target.documentPath))
  )
}

export const probeLocalDocumentExistence = (
  state: AppState,
  probes: readonly { fileId: string; filePath: string }[]
) =>
  Promise.all(
    probes.map(({ fileId, filePath }) => {
      const live = state.openFiles.find((f) => f.id === fileId)
      return live
        ? capturePathExistence(() =>
            window.api.fs.pathExists({ filePath, access: editorTabFileAccess(state, live) })
          )
        : Promise.resolve({ error: 'tab closed' })
    })
  )
