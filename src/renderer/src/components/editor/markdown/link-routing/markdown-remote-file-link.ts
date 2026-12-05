import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  hostGrantedEditorFields,
  resolveHostWorkspaceFile
} from '@/components/terminal-pane/host-files/terminal-host-workspace-file'
import {
  assertEditorFileOperationCurrent,
  captureEditorFileOperationProvenance,
  type EditorFileOperationProvenance
} from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { findMarkdownPreviewTargetWorktree } from '@/components/editor/markdown-preview/links/markdown-preview-source-routing'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import {
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

export type RemoteMarkdownFileLinkResolution =
  | {
      kind: 'workspace-file'
      worktreeId: string
      worktreePath: string
      executionHostId: ExecutionHostId
      absolutePath: string
      relativePath: string
      runtimeEnvironmentId: string | null
      externalSshTargetId?: string
      operationProvenance?: EditorFileOperationProvenance
    }
  | {
      kind: 'granted-file'
      worktreeId: string
      absolutePath: string
      relativePath: string
      runtimeEnvironmentId: string
      terminalArtifactGrantId: string
      readOnly?: true
    }
  | {
      kind: 'ssh-external-file'
      worktreeId: string
      absolutePath: string
      relativePath: string
      externalSshTargetId: string
    }
  | {
      kind: 'directory'
      displayPath: string
    }
  | {
      kind: 'error'
      message: string
    }
  | {
      kind: 'aborted'
    }

function missingFileMessage(displayPath: string): string {
  return translate(
    'auto.components.editor.MarkdownPreview.6c043947ae',
    'File not found: {{value0}}',
    {
      value0: displayPath
    }
  )
}

function directoryMessage(displayPath: string): string {
  return translate(
    'auto.components.editor.MarkdownPreview.759463a221',
    'Cannot open directory: {{value0}}',
    { value0: displayPath }
  )
}

/** Resolve an outside-worktree Markdown file link on its owning runtime or SSH host, never on this client's disk. */
export async function resolveRemoteMarkdownFileLink({
  sourceOwner,
  sourceWorktreeId,
  worktreeRoot,
  absolutePath,
  getState,
  isCurrent = () => true
}: {
  sourceOwner: Extract<HttpLinkSourceOwner, { kind: 'runtime' | 'ssh' }>
  sourceWorktreeId: string | null
  worktreeRoot: string | null
  absolutePath: string
  getState?: () => AppState
  isCurrent?: () => boolean
}): Promise<RemoteMarkdownFileLinkResolution> {
  if (!sourceWorktreeId) {
    return { kind: 'error', message: missingFileMessage(absolutePath) }
  }

  if (sourceOwner.kind === 'runtime') {
    const runtimeEnvironmentId = sourceOwner.runtimeEnvironmentId
    const fileContext: RuntimeFileOperationArgs = {
      target: runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
      worktreeId: sourceWorktreeId,
      worktreePath: worktreeRoot
    }
    try {
      // Why hostFileOnly: remote Markdown links must never fall back to probing this viewer's local disk.
      const resolved = await resolveHostWorkspaceFile(fileContext, absolutePath, {
        hostFileOnly: true
      })
      if (!isCurrent()) {
        return { kind: 'aborted' }
      }
      if (!resolved) {
        if (worktreeRoot === null) {
          return { kind: 'error', message: missingFileMessage(absolutePath) }
        }
        const insideRelativePath = relativePathInsideRoot(worktreeRoot, absolutePath)
        if (insideRelativePath === null) {
          return { kind: 'error', message: missingFileMessage(absolutePath) }
        }
        const stats = await statRuntimePath(fileContext, absolutePath)
        if (!isCurrent()) {
          return { kind: 'aborted' }
        }
        if (stats.isDirectory) {
          return { kind: 'directory', displayPath: insideRelativePath || absolutePath }
        }
        return {
          kind: 'workspace-file',
          worktreeId: sourceWorktreeId,
          worktreePath: worktreeRoot,
          executionHostId: `runtime:${runtimeEnvironmentId}`,
          absolutePath,
          relativePath: insideRelativePath,
          runtimeEnvironmentId
        }
      }
      if (resolved.kind === 'grant') {
        return {
          kind: 'granted-file',
          worktreeId: sourceWorktreeId,
          absolutePath: resolved.absolutePath,
          relativePath: resolved.absolutePath,
          runtimeEnvironmentId,
          ...hostGrantedEditorFields(resolved)
        }
      }
      if (resolved.kind === 'host') {
        const relativePath =
          relativePathInsideRoot(resolved.worktreePath, resolved.absolutePath) ??
          resolved.absolutePath
        if (resolved.isDirectory) {
          return { kind: 'directory', displayPath: relativePath || resolved.absolutePath }
        }
        return {
          kind: 'workspace-file',
          worktreeId: resolved.worktreeId,
          worktreePath: resolved.worktreePath,
          executionHostId: resolved.executionHostId,
          absolutePath: resolved.absolutePath,
          relativePath,
          runtimeEnvironmentId
        }
      }
      return { kind: 'error', message: missingFileMessage(absolutePath) }
    } catch (error) {
      if (!isCurrent()) {
        return { kind: 'aborted' }
      }
      return {
        kind: 'error',
        message: extractIpcErrorMessage(error, missingFileMessage(absolutePath))
      }
    }
  }

  if (getState) {
    const initialState = getState()
    const siblingWorktree = findMarkdownPreviewTargetWorktree(
      selectWorktreesByRepo(initialState),
      absolutePath,
      null,
      sourceOwner
    )
    const siblingRelativePath = siblingWorktree
      ? relativePathInsideRoot(siblingWorktree.path, absolutePath)
      : null
    if (siblingWorktree && siblingRelativePath !== null) {
      const siblingHostId = toSshExecutionHostId(sourceOwner.connectionId)
      let siblingProvenance: EditorFileOperationProvenance
      try {
        siblingProvenance = captureEditorFileOperationProvenance(
          initialState,
          siblingWorktree.id,
          null,
          true,
          siblingHostId
        )
      } catch {
        return { kind: 'aborted' }
      }
      try {
        const stats = await statRuntimePath(
          {
            target: { kind: 'local' },
            worktreeId: siblingWorktree.id,
            worktreePath: siblingWorktree.path,
            connectionId: sourceOwner.connectionId
          },
          absolutePath
        )
        if (!isCurrent()) {
          return { kind: 'aborted' }
        }
        if (stats.isDirectory) {
          return { kind: 'directory', displayPath: siblingRelativePath }
        }
      } catch {
        return isCurrent()
          ? { kind: 'error', message: missingFileMessage(siblingRelativePath) }
          : { kind: 'aborted' }
      }
      const liveState = getState()
      try {
        assertEditorFileOperationCurrent(liveState, siblingWorktree.id, siblingProvenance)
      } catch {
        return { kind: 'aborted' }
      }
      if (
        getConnectionIdForFileFromState(liveState, siblingWorktree.id, absolutePath) !==
        sourceOwner.connectionId
      ) {
        return { kind: 'aborted' }
      }
      return {
        kind: 'workspace-file',
        worktreeId: siblingWorktree.id,
        worktreePath: siblingWorktree.path,
        executionHostId: siblingHostId,
        absolutePath,
        relativePath: siblingRelativePath,
        runtimeEnvironmentId: null,
        externalSshTargetId: sourceOwner.connectionId,
        operationProvenance: siblingProvenance
      }
    }
  }

  const sshFileContext: RuntimeFileOperationArgs = {
    target: { kind: 'local' },
    worktreeId: sourceWorktreeId,
    worktreePath: worktreeRoot,
    connectionId: sourceOwner.connectionId
  }
  try {
    const stats = await statRuntimePath(sshFileContext, absolutePath)
    if (!isCurrent()) {
      return { kind: 'aborted' }
    }
    if (stats.isDirectory) {
      return { kind: 'directory', displayPath: absolutePath }
    }
    return {
      kind: 'ssh-external-file',
      worktreeId: sourceWorktreeId,
      absolutePath,
      relativePath: absolutePath,
      externalSshTargetId: sourceOwner.connectionId
    }
  } catch (error) {
    if (!isCurrent()) {
      return { kind: 'aborted' }
    }
    return {
      kind: 'error',
      message: extractIpcErrorMessage(error, missingFileMessage(absolutePath))
    }
  }
}

export function showRemoteMarkdownFileResolutionError(
  resolution: Extract<RemoteMarkdownFileLinkResolution, { kind: 'directory' | 'error' }>
): void {
  toast.error(
    resolution.kind === 'directory' ? directoryMessage(resolution.displayPath) : resolution.message
  )
}
