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
import { captureTerminalDropTarget, getCurrentTerminalDropTransport } from './terminal-drop-target'
import { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { captureMarkdownDropPreview } from './terminal-markdown-drop-preview'
import { resolveTerminalDropTargetShell } from './terminal-drop-shell'
import { writeTerminalDropPathsToCapturedTarget } from './terminal-drop-path-writer'
import { resolveInternalTerminalDropPane } from './terminal-drop-pane-resolution'
import { showTerminalDropWriteFailure } from './terminal-drop-write-failure'
import type { TerminalDropWriteFailureReason } from './terminal-drop-write-failure'
import { getTerminalInternalFileDropRejectionMessage } from './terminal-drop-internal-rejection-message'
import { resolveAgentStagingWorktreePath } from '@/runtime/files/imports/agent-file-staging'
import { useAppStore } from '@/store/index'
import { getLocalWslDropTarget, toLocalWslDropPath } from './terminal-drop-local-wsl'
import './terminal-native-file-drop-destination'
import type { NativeTerminalFileDropArgs } from './terminal-native-file-drop-destination'

type InternalArgs = Omit<NativeTerminalFileDropArgs, 'paths' | 'pane'> & {
  dataTransfer: Pick<DataTransfer, 'getData'>
  dropTarget?: EventTarget | null
  paneLeafId?: string
  altKey?: boolean
}

export type InternalTerminalFileDropResult =
  | { status: 'ignored'; reason: 'empty' | 'no-pane' | 'no-transport' | 'worktree-unavailable' }
  | {
      status: 'cancelled'
      reason: TerminalDropWriteFailureReason
      pathCount: number
    }
  | { status: 'pasted'; pathCount: number }
  | {
      status: 'rejected'
      reason: 'paths-too-large' | 'too-many-paths' | 'source-host-mismatch' | 'control-characters'
    }

export async function handleInternalTerminalFileDrop({
  manager,
  paneTransports,
  worktreeId,
  tabId,
  cwd,
  dataTransfer,
  dropTarget,
  paneLeafId,
  altKey
}: InternalArgs): Promise<InternalTerminalFileDropResult> {
  const dragPaths = readWorkspaceFileDragPaths(dataTransfer, { includeOriginalPathCount: true })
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
  // A local WSL shell cannot open the Windows spelling of an explorer path.
  const localWslDrop =
    !runtimeEnvironmentId && connectionId === null
      ? getLocalWslDropTarget(useAppStore.getState(), worktreeId, worktreePath)
      : null
  const targetShell = localWslDrop
    ? 'posix'
    : resolveTerminalDropTargetShell({
        activeRuntimeEnvironmentId: runtimeEnvironmentId,
        worktreePath,
        connectionId
      })

  if (altKey && dragPaths.originalPathCount === 1) {
    const preview = captureMarkdownDropPreview(
      {
        workspaceId: source.workspaceId,
        executionHostId: source.executionHostId,
        runtimeEnvironmentId: sourceRuntimeEnvironmentId
      },
      paths[0],
      worktreeId
    )
    const owner = preview ? captureTerminalDropTransportOwner(transport) : null
    const current = () => {
      try {
        owner?.assertCurrent()
        return (
          Boolean(getCurrentTerminalDropTransport(manager, paneTransports, dropTargetSnapshot)) &&
          resolveAgentStagingWorktreePath(
            worktreeId,
            runtimeEnvironmentId ? undefined : cwd,
            host?.id,
            runtimeEnvironmentId
          ) === worktreePath
        )
      } catch {
        return false
      }
    }
    if (preview && (await preview.open(current))) {
      return { status: 'pasted', pathCount: 0 }
    }
    if (!current()) {
      return { status: 'cancelled', reason: 'target-stale', pathCount: 0 }
    }
  }
  const writeResult = await writeTerminalDropPathsToCapturedTarget({
    dropTarget: dropTargetSnapshot,
    manager,
    paneTransports,
    paths: localWslDrop ? paths.map((path) => toLocalWslDropPath(path, localWslDrop)) : paths,
    targetShell
  })
  showTerminalDropWriteFailure(writeResult)
  const pathCount = writeResult.writtenIndices.length
  if (pathCount > 0) {
    recordTerminalUserInputForLeaf(tabId, pane.leafId)
    if (!runtimeEnvironmentId && connectionId === null && host?.kind === 'local') {
      for (const index of writeResult.writtenIndices) {
        recordRecentTerminalImage(pane.terminal, paths[index])
      }
    }
  }
  if (writeResult.skippedControlPaths && pathCount === 0 && !writeResult.failureReason) {
    return { status: 'rejected', reason: 'control-characters' }
  }
  if (writeResult.targetCurrent) {
    pane.terminal.focus()
  }
  if (writeResult.failureReason) {
    return {
      status: 'cancelled',
      reason: writeResult.failureReason,
      pathCount
    }
  }
  return { status: 'pasted', pathCount }
}
