import { eligibleWatchWorkspaceIds } from './editor-external-watch-scope'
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
  type EditorExternalWatchTarget
} from './editor-external-watch-targets'
import {
  resolveEditorExternalWatchTargetRows,
  type EditorExternalWatchTargetRows
} from './editor-external-watch-target-rows'
import {
  selectWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'

export const documentWatchFields = [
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
] as const
type DocumentState = Pick<AppState, (typeof documentWatchFields)[number]>

type LocalDocumentWatchCandidate = {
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
function collectLocalDocumentWatchCandidates(state: DocumentState): LocalDocumentWatchCandidate[] {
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

let inputs: readonly unknown[] = []
let candidates: LocalDocumentWatchCandidate[] = []
let visible = new Map<string, EditorExternalWatchTarget>()
let owners: string[] = []
let visibility: readonly unknown[] = []
const sameInputs = (a: readonly unknown[], b: readonly unknown[]) =>
  a.length === b.length && a.every((v, i) => v === b[i])

export function selectVisibleDocumentWatches(
  state: DocumentState,
  sectionTargets: readonly EditorExternalWatchTarget[]
) {
  const nextInputs = [
    state.openFiles,
    selectWorktreesByRepo(state),
    state.repos,
    selectFolderWorkspaces(state),
    state.projectGroups,
    state.activeWorktreeId,
    state.lastVisitedAtByWorktreeId,
    sectionTargets
  ]
  if (!sameInputs(inputs, nextInputs)) {
    inputs = nextInputs
    candidates = collectLocalDocumentWatchCandidates(state)
    if (candidates.length) {
      const eligible = eligibleWatchWorkspaceIds(state, sectionTargets)
      candidates = candidates.filter(
        ({ floating, worktreeId }) => floating || eligible.has(worktreeId)
      )
    }
    owners = [...new Set(candidates.map((candidate) => candidate.worktreeId))]
    visibility = []
  }
  if (!candidates.length) {
    if (visible.size) {
      visible = new Map()
    }
    return visible
  }
  const floatingVisible = selectFloatingWorkspacePanelVisible(state)
  const nextVisibility: unknown[] = [floatingVisible]
  for (const id of owners) {
    nextVisibility.push(state.groupsByWorktree[id], state.unifiedTabsByWorktree[id])
  }
  if (sameInputs(visibility, nextVisibility)) {
    return visible
  }
  visibility = nextVisibility
  const displayed = new Map<string, Set<string>>()
  const next = new Map<string, EditorExternalWatchTarget>()
  for (const { worktreeId, fileId, floating, key, target } of candidates) {
    if (floating && !floatingVisible) {
      continue
    }
    let ids = displayed.get(worktreeId)
    if (!ids) {
      ids = new Set()
      const active = new Map(
        state.groupsByWorktree[worktreeId]?.map((group) => [group.id, group.activeTabId])
      )
      for (const tab of state.unifiedTabsByWorktree[worktreeId] ?? []) {
        if (active.get(tab.groupId) === tab.id) {
          ids.add(tab.entityId)
        }
      }
      displayed.set(worktreeId, ids)
    }
    if (ids.has(fileId)) {
      next.set(key, target)
    }
  }
  if (next.size !== visible.size || [...next.keys()].some((key) => !visible.has(key))) {
    visible = next
  }
  return visible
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
