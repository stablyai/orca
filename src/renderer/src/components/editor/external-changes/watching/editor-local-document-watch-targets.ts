import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../../../shared/file-access/cross-platform-path'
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
import { isVirtualEditorFile } from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import { hasIgnoredRecursiveWatchComponent } from './editor-external-watch-symlink-coverage'
import {
  resolveEditorExternalWatchTargetRows,
  type EditorExternalWatchTargetRows
} from './editor-external-watch-target-rows'
import {
  getEditorExternalWatchTargetKey,
  getOpenFileWatchConsumer,
  type EditorExternalWatchTarget,
  type EditorExternalWatchTargetState
} from './editor-external-watch-targets'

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

export function collectLocalDocumentWatchTargets(
  state: EditorExternalWatchTargetState,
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
      const tabs = state.unifiedTabsByWorktree?.[wtId] ?? []
      ids = new Set(
        (state.groupsByWorktree?.[wtId] ?? []).flatMap((g) => {
          const tab = g.activeTabId
            ? tabs.find((t) => t.groupId === g.id && t.id === g.activeTabId)
            : undefined
          return tab ? [tab.entityId] : []
        })
      )
      displayed.set(wtId, ids)
    }
    return ids.has(fileId)
  }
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
    const root = floating
      ? null
      : localOwnerRoot(
          resolveEditorExternalWatchTargetRows(state, file.worktreeId, consumer.hostId)
        )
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
    const key = getEditorExternalWatchTargetKey(target)
    if (
      (floating ? floatingVisible : watchEligibleIds.has(file.worktreeId)) &&
      isDisplayed(file.worktreeId, file.id)
    ) {
      const prev = targetsByKey.get(key)
      targetsByKey.set(key, prev?.access && !access ? prev : target)
    } else {
      hidden.add(key)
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
