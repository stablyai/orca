import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { isRemoteRuntimeFileOperation } from '@/runtime/files/runtime-file-routing'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import {
  hostGrantedEditorFields,
  resolveHostWorkspaceFile
} from '@/components/terminal-pane/host-files/terminal-host-workspace-file'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  resolveServedSshRuntimeChannel,
  sshFileChannelUnavailableMessage,
  type ServedSshRuntimeChannelState
} from './markdown-ssh-served-channel'

export type RemoteMarkdownFileLinkResolution =
  | {
      kind: 'workspace-file'
      worktreeId: string
      worktreePath: string
      executionHostId: ExecutionHostId
      absolutePath: string
      relativePath: string
      runtimeEnvironmentId: string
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

/** Resolve a remote Markdown file link on its owning runtime or served SSH host, never on this client's disk. */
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
  getState?: () => ServedSshRuntimeChannelState
  isCurrent?: () => boolean
}): Promise<RemoteMarkdownFileLinkResolution> {
  let runtimeEnvironmentId: string
  let anchorWorktreeId: string | null
  let anchorWorktreeRoot: string | null

  if (sourceOwner.kind === 'ssh') {
    const channel = resolveServedSshRuntimeChannel(
      getState?.(),
      sourceOwner.connectionId,
      sourceWorktreeId,
      worktreeRoot,
      absolutePath
    )
    if (!channel) {
      return { kind: 'error', message: sshFileChannelUnavailableMessage() }
    }
    runtimeEnvironmentId = channel.runtimeEnvironmentId
    anchorWorktreeId = channel.worktreeId
    anchorWorktreeRoot = channel.worktreePath
  } else {
    runtimeEnvironmentId = sourceOwner.runtimeEnvironmentId
    anchorWorktreeId = sourceWorktreeId
    anchorWorktreeRoot = worktreeRoot
  }

  if (!anchorWorktreeId) {
    return { kind: 'error', message: missingFileMessage(absolutePath) }
  }

  const fileContext: RuntimeFileOperationArgs = {
    target: runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
    worktreeId: anchorWorktreeId,
    worktreePath: anchorWorktreeRoot
  }
  const executionHostId = toRuntimeExecutionHostId(runtimeEnvironmentId)

  try {
    // Handles both workspace-relative targets and directly addressable runtime scratch files (chat-scratch/<id>/).
    if (isRemoteRuntimeFileOperation(fileContext, absolutePath)) {
      const stats = await statRuntimePath(fileContext, absolutePath)
      if (!isCurrent()) {
        return { kind: 'aborted' }
      }
      const insideRelativePath =
        anchorWorktreeRoot !== null
          ? relativePathInsideRoot(anchorWorktreeRoot, absolutePath)
          : null
      const displayPath = insideRelativePath ?? absolutePath
      if (stats.isDirectory) {
        return { kind: 'directory', displayPath: displayPath || absolutePath }
      }
      return {
        kind: 'workspace-file',
        worktreeId: anchorWorktreeId,
        worktreePath: anchorWorktreeRoot ?? '',
        executionHostId,
        absolutePath,
        relativePath: displayPath,
        runtimeEnvironmentId
      }
    }

    // Why hostFileOnly: remote Markdown links must never fall back to probing this viewer's local disk.
    const resolved = await resolveHostWorkspaceFile(fileContext, absolutePath, {
      hostFileOnly: true
    })
    if (!isCurrent()) {
      return { kind: 'aborted' }
    }
    if (!resolved) {
      return { kind: 'error', message: missingFileMessage(absolutePath) }
    }
    if (resolved.kind === 'grant') {
      return {
        kind: 'granted-file',
        worktreeId: anchorWorktreeId,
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

export function showRemoteMarkdownFileResolutionError(
  resolution: Extract<RemoteMarkdownFileLinkResolution, { kind: 'directory' | 'error' }>
): void {
  toast.error(
    resolution.kind === 'directory' ? directoryMessage(resolution.displayPath) : resolution.message
  )
}
