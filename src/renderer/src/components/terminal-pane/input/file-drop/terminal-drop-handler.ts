import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { recordTerminalUserInputForLeaf } from '../terminal-input-activity'
import { recordRecentTerminalImage } from '../recent-terminal-images'
import {
  isResolvedWorkspaceFileDragExecutionHost,
  readWorkspaceFileDragPaths,
  readWorkspaceFileDragSource
} from '@/lib/files/drop/workspace-file-drag'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import { captureTerminalDropTarget, getCurrentTerminalDropTransport } from './terminal-drop-target'
import { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { captureTerminalMarkdownDrop, isTerminalMarkdownDropPath } from './terminal-markdown-drop'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'
import { resolveTerminalDropTargetShell } from './terminal-drop-shell'
import { writeTerminalDropPathsToCapturedTarget } from './terminal-drop-path-writer'
import { resolveInternalTerminalDropPane } from './terminal-drop-pane-resolution'
import { showTerminalDropWriteFailure } from './terminal-drop-write-failure'
import type { TerminalDropWriteFailureReason } from './terminal-drop-write-failure'
import { getTerminalInternalFileDropRejectionMessage } from './terminal-drop-internal-rejection-message'
import { resolveAgentStagingWorktreePath } from '@/runtime/files/imports/agent-file-staging'
import './terminal-native-file-drop-destination'
import type { NativeTerminalFileDropArgs } from './terminal-native-file-drop-destination'

type InternalArgs = Omit<NativeTerminalFileDropArgs, 'paths' | 'pane' | 'isPaneCurrent'> & {
  dataTransfer: Pick<DataTransfer, 'getData'>
  dropTarget?: EventTarget | null
  paneLeafId?: string
}

export type InternalTerminalFileDropResult =
  | { status: 'ignored'; reason: 'empty' | 'no-pane' | 'no-transport' | 'worktree-unavailable' }
  | {
      status: 'cancelled'
      reason: TerminalDropWriteFailureReason
      pathCount: number
    }
  | { status: 'pasted'; pathCount: number }
  | { status: 'preview-handled' }
  | { status: 'cancelled'; reason: 'write-failed'; pathCount: 0 }
  | { status: 'rejected'; reason: 'paths-too-large' | 'too-many-paths' | 'source-host-mismatch' }

export async function handleInternalTerminalFileDrop({
  manager,
  paneTransports,
  worktreeId,
  tabId,
  cwd,
  dataTransfer,
  altKey,
  dropTarget,
  paneLeafId
}: InternalArgs): Promise<InternalTerminalFileDropResult> {
  const shouldPreviewMarkdown = altKey && isWindowsDesktopClient()
  let dragPaths = readWorkspaceFileDragPaths(dataTransfer)
  if (shouldPreviewMarkdown) {
    const uncollapsedPaths = readWorkspaceFileDragPaths(dataTransfer, {
      collapseDescendantsForMove: false
    })
    if (
      uncollapsedPaths.status === 'accepted' &&
      uncollapsedPaths.paths.some(isTerminalMarkdownDropPath)
    ) {
      dragPaths = uncollapsedPaths
    }
  }
  if (dragPaths.status === 'rejected') {
    toast.error(getTerminalInternalFileDropRejectionMessage(dragPaths.reason))
    return { status: 'rejected', reason: dragPaths.reason }
  }

  const paths = dragPaths.paths
  if (paths.length === 0) {
    return { status: 'ignored', reason: 'empty' }
  }

  const pane = resolveInternalTerminalDropPane(manager, dropTarget, paneLeafId)
  if (!pane) {
    return { status: 'ignored', reason: 'no-pane' }
  }
  const transport = paneTransports.get(pane.id)
  if (!transport) {
    return { status: 'ignored', reason: 'no-transport' }
  }
  const host = parseExecutionHostId(transport.getExecutionHostId?.())
  const runtimeEnvironmentId =
    transport.getRuntimeEnvironmentId?.() ?? (host?.kind === 'runtime' ? host.environmentId : null)
  // A paired host's local terminal belongs to that host, not this desktop.
  const targetExecutionHostId =
    host?.kind === 'local' && runtimeEnvironmentId
      ? toRuntimeExecutionHostId(runtimeEnvironmentId)
      : host?.id
  const source = readWorkspaceFileDragSource(dataTransfer)
  const sourceHost = parseExecutionHostId(source?.executionHostId)
  const sourceRuntimeEnvironmentId =
    source?.runtimeEnvironmentId ??
    (sourceHost?.kind === 'runtime' ? sourceHost.environmentId : null)
  if (
    !source ||
    !isResolvedWorkspaceFileDragExecutionHost(source.executionHostId) ||
    source.executionHostId !== targetExecutionHostId ||
    sourceRuntimeEnvironmentId !== runtimeEnvironmentId ||
    (host?.kind === 'runtime' && runtimeEnvironmentId !== host.environmentId)
  ) {
    toast.error(getTerminalInternalFileDropRejectionMessage('source-host-mismatch'))
    return { status: 'rejected', reason: 'source-host-mismatch' }
  }
  const dropTargetSnapshot = captureTerminalDropTarget(pane, transport)
  const worktreePath = resolveAgentStagingWorktreePath(
    worktreeId,
    runtimeEnvironmentId ? undefined : cwd,
    host?.id,
    runtimeEnvironmentId
  )
  if (!worktreePath) {
    return { status: 'ignored', reason: 'worktree-unavailable' }
  }
  const connectionId = getConnectionId(worktreeId)
  if (!runtimeEnvironmentId && connectionId === undefined) {
    // Unresolved ownership cannot distinguish local, WSL and SSH paths; refuse rather than guess.
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.drop.handler.0c77693641',
        'Worktree not ready — try again in a moment.'
      )
    )
    return { status: 'ignored', reason: 'worktree-unavailable' }
  }
  const targetShell = resolveTerminalDropTargetShell({
    activeRuntimeEnvironmentId: runtimeEnvironmentId,
    worktreePath,
    connectionId
  })

  let markdown: Awaited<ReturnType<ReturnType<typeof captureTerminalMarkdownDrop>>> | undefined
  if (
    shouldPreviewMarkdown &&
    dragPaths.originalPathCount === 1 &&
    paths.length === 1 &&
    isTerminalMarkdownDropPath(paths[0]!)
  ) {
    try {
      markdown = await captureTerminalMarkdownDrop({
        worktreeId,
        source,
        owner: captureTerminalDropTransportOwner(transport),
        isPaneCurrent: () =>
          Boolean(getCurrentTerminalDropTransport(manager, paneTransports, dropTargetSnapshot))
      })(paths)
      if (!markdown.isCurrent()) {
        return { status: 'cancelled', reason: 'target-stale', pathCount: 0 }
      }
    } catch (error) {
      toast.error(terminalFileDropErrorMessage(error, 'drop'))
      return { status: 'ignored', reason: 'worktree-unavailable' }
    }
  }
  let terminalPaths = markdown?.terminalPaths ?? paths
  if (!terminalPaths.length && markdown) {
    const previewResult = await markdown.openPreview()
    if (!markdown.isCurrent()) {
      return { status: 'cancelled', reason: 'target-stale', pathCount: 0 }
    }
    if (!previewResult) {
      return { status: 'preview-handled' }
    }
    if (previewResult === 'preview-accepted' || previewResult === 'preview-refused') {
      return { status: 'preview-handled' }
    }
    terminalPaths =
      previewResult.kind === 'source-paths'
        ? [...previewResult.paths]
        : previewResult.results.flatMap((result) =>
            result.status === 'imported' ? [result.destPath] : []
          )
  }
  let writeResult: Awaited<ReturnType<typeof writeTerminalDropPathsToCapturedTarget>> | undefined
  try {
    writeResult = await writeTerminalDropPathsToCapturedTarget({
      dropTarget: dropTargetSnapshot,
      manager,
      paneTransports,
      paths: terminalPaths,
      targetShell,
      isCurrent: markdown?.isCurrent
    })
  } catch (error) {
    toast.error(terminalFileDropErrorMessage(error, 'drop'))
  }
  if (writeResult) {
    showTerminalDropWriteFailure(writeResult.failureReason)
    if (writeResult.sentAnyPath) {
      recordTerminalUserInputForLeaf(tabId, pane.leafId)
      if (!runtimeEnvironmentId && connectionId === null && host?.kind === 'local') {
        for (const path of terminalPaths.slice(0, writeResult.pathsWritten)) {
          recordRecentTerminalImage(pane.terminal, path)
        }
      }
    }
    if (writeResult.targetCurrent) {
      pane.terminal.focus()
    }
  }
  if (markdown && !markdown.isCurrent()) {
    return {
      status: 'cancelled',
      reason: 'target-stale',
      pathCount: writeResult?.pathsWritten ?? 0
    }
  }
  if (!writeResult) {
    return { status: 'cancelled', reason: 'write-failed', pathCount: 0 }
  }
  if (writeResult.failureReason) {
    return {
      status: 'cancelled',
      reason: writeResult.failureReason,
      pathCount: writeResult.pathsWritten
    }
  }
  return { status: 'pasted', pathCount: writeResult.pathsWritten }
}
