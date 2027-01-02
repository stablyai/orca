import { toWorktreeRelativePath } from '#shared/terminal/links/terminal-links'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { collectTabGroupLayoutGroupIds } from '#shared/workspace-layout/tab-groups/tab-group-moves'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { afterPendingGroupOpens } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { selectFloatingWorkspacePanelVisible } from '@/store/workspaces/floating/floating-workspace-panel-selector'
import type { AppState } from '@/store/types'
import { toast } from 'sonner'
import type { FileDocument } from '#shared/file-listing/file-document'
import { revealFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-panel-reveal'
import { openDocumentInFloatingWorkspace } from '@/components/floating-terminal/workspace/open-document-in-floating-workspace'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'

type OsDocumentTarget = { worktreeId: string; groupId: string; created: boolean }

function hasWorkspaceView(state: AppState): boolean {
  return (
    state.activeView === 'terminal' &&
    !selectStartPageShown(state) &&
    !selectFloatingWorkspacePanelVisible(state)
  )
}

/** Bind a multi-file selection to one visible, local destination. Never use a remote path for a shell request. */
function osDocumentTarget(state: AppState): OsDocumentTarget | null {
  const worktreeId = state.activeWorktreeId
  if (
    !state.settings?.editorOpenOsFilesToSide ||
    !worktreeId ||
    worktreeId === FLOATING_TERMINAL_WORKTREE_ID ||
    !hasWorkspaceView(state) ||
    getKnownExecutionHostIdForWorktree(state, worktreeId) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return null
  }
  const source = state.activeGroupIdByWorktree[worktreeId]
  let layout = state.layoutByWorktree[worktreeId]
  if (!source || !layout) {
    return null
  }
  // Walk the active branch so stacked rows keep their own side tabs. Reuse a focused
  // right group instead of splitting it again for every subsequent Open With.
  let right: string | undefined
  while (layout.type === 'split') {
    const second = collectTabGroupLayoutGroupIds(layout.second)
    const inSecond = second.has(source)
    if (layout.direction === 'horizontal') {
      right = inSecond ? source : second.values().next().value
    }
    layout = inSecond ? layout.second : layout.first
  }
  if (layout.groupId !== source) {
    return null
  }
  const groupId =
    right ?? state.createEmptySplitGroup(worktreeId, source, 'right', { activate: false })
  return groupId ? { worktreeId, groupId, created: !right } : null
}

function stillLocal({ worktreeId, groupId }: OsDocumentTarget): boolean {
  const state = useAppStore.getState()
  return (
    hasWorkspaceView(state) &&
    state.activeWorktreeId === worktreeId &&
    getKnownExecutionHostIdForWorktree(state, worktreeId) === LOCAL_EXECUTION_HOST_ID &&
    !!state.groupsByWorktree[worktreeId]?.some((group) => group.id === groupId)
  )
}

async function openInRightSplit(
  target: OsDocumentTarget,
  filePath: string
): Promise<string | undefined> {
  const { worktreeId } = target
  const worktreePath = selectKnownWorktreeById(
    useAppStore.getState(),
    worktreeId,
    LOCAL_EXECUTION_HOST_ID
  )?.path
  let relativePath = filePath
  if (worktreePath) {
    const candidate = toWorktreeRelativePath(filePath, worktreePath, {
      foldUnicode: worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath)
    })
    if (candidate) {
      // Keep project navigation for contained files. A link outside the root is a user-named file.
      const stat = await statUserOpenedPath(
        { target: { kind: 'local' }, worktreeId, worktreePath },
        filePath
      )
      if (!stillLocal(target)) {
        return undefined
      }
      if (!stat.escapesWorktree) {
        relativePath = candidate
      }
    }
  }
  return useAppStore.getState().openFile(
    {
      filePath,
      relativePath,
      worktreeId: target.worktreeId,
      language: detectLanguage(filePath),
      mode: 'edit',
      runtimeEnvironmentId: null
    },
    {
      preview: false,
      targetGroupId: target.groupId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      suppressActiveRuntimeFallback: true,
      focusEditor: true
    },
    () => stillLocal(target)
  )
}

async function openOsRequestedDocuments(documents: FileDocument[]): Promise<void> {
  // Validate preload payload shape before length/access; older or mismatched preloads may return non-arrays.
  if (!Array.isArray(documents) || documents.length === 0) {
    return
  }
  const store = useAppStore.getState()
  const target = osDocumentTarget(store)
  let openedFloating = false
  for (const document of documents) {
    // Isolate per-file failures so a multi-file selection still opens the remaining documents.
    try {
      // A workspace switch can cancel the open while the editor checks for a file alias.
      if (
        target &&
        stillLocal(target) &&
        (await openInRightSplit(target, document.filePath)) !== undefined
      ) {
        continue
      }
      await openDocumentInFloatingWorkspace(store.openFile, document)
      openedFloating = true
    } catch (error) {
      reportOsRequestedDocumentFailure(error)
    }
  }
  if (target?.created) {
    // Another window may already own every file. Wait until main answers before dropping the empty split.
    afterPendingGroupOpens(target.groupId, () =>
      useAppStore.getState().closeEmptyGroup(target.worktreeId, target.groupId)
    )
  }
  if (!openedFloating) {
    return
  }
  // Enable floating workspace before revealing OS-requested files or the opened tabs remain invisible.
  if (store.settings?.floatingTerminalEnabled !== true) {
    await store.updateSettings({ floatingTerminalEnabled: true })
  }
  // Why deferred a frame: the panel only honors the toggle once the enabled flag has reached React.
  requestAnimationFrame(() => revealFloatingWorkspacePanel(useAppStore.getState()))
}

function reportOsRequestedDocumentFailure(error: unknown): void {
  console.error('Failed to open documents requested by the OS:', error)
  toast.error(translate('osDocumentOpen.failed', 'Failed to open the file.'))
}

export function registerOsMarkdownFileOpenBridge(unsubs: (() => void)[]): void {
  // Startup restoration replaces tabs; keep OS requests in main until it finishes.
  if (!useAppStore.getState().workspaceSessionReady) {
    const unsubscribe = useAppStore.subscribe((state) => {
      if (state.workspaceSessionReady) {
        unsubscribe()
        registerOsMarkdownFileOpenBridge(unsubs)
      }
    })
    unsubs.push(unsubscribe)
    return
  }
  // Keep the legacy local IPC names; the payload also carries CSV/TSV documents.
  const unsubscribe = window.api.ui.onOpenMarkdownFiles?.((documents) => {
    void openOsRequestedDocuments(documents).catch(reportOsRequestedDocumentFailure)
  })
  if (unsubscribe) {
    unsubs.push(unsubscribe)
  }

  // Why: a cold-start "Open With" resolves before this listener attaches; drain what main queued.
  const pending = window.api.ui.consumePendingMarkdownFileOpens?.()
  if (pending && typeof pending.then === 'function') {
    void pending.then(openOsRequestedDocuments).catch(reportOsRequestedDocumentFailure)
  }
}
