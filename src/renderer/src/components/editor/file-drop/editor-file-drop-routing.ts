import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  isPathInsideWorktree,
  toWorktreeRelativePath
} from '../../../../../shared/terminal/links/terminal-links'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { UserOpenedPathStat } from '@/lib/files/access/user-opened-local-path'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'
import type { EditorFileDropContext } from './editor-file-drop-ownership'
import type { MarkdownPreviewDrop } from './editor-file-drop-destination'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type ClassifiedMarkdownDropFile = Pick<UserOpenedPathStat, 'escapesWorktree'> & {
  readonly filePath: string
}

export function shouldUploadRemoteEditorFileDrop(
  target: RuntimeClientTarget,
  connectionId: string | null | undefined
): boolean {
  return target.kind === 'environment' || Boolean(connectionId?.trim())
}

export type EditorFileDropOpenOptions = {
  readonly preclassifiedMarkdownFiles?: readonly ClassifiedMarkdownDropFile[]
}

export function getRelativePathForEditorFileDrop(
  filePath: string,
  worktreePath: string | undefined,
  escapesWorktree: boolean
): string {
  if (worktreePath && !escapesWorktree && isPathInsideWorktree(filePath, worktreePath)) {
    const maybeRelative = toWorktreeRelativePath(filePath, worktreePath)
    if (maybeRelative !== null && maybeRelative.length > 0) {
      return maybeRelative
    }
  }
  return filePath
}

export function sourceStampMatchesFileContext(
  source: WorkspaceFileDragSource,
  context: EditorFileDropContext
): boolean {
  const host = parseExecutionHostId(source.executionHostId)
  const runtimeEnvironmentId =
    source.runtimeEnvironmentId ?? (host?.kind === 'runtime' ? host.environmentId : null)
  return (
    Boolean(host) &&
    (host?.kind === 'runtime' ? 'local' : source.executionHostId) ===
      context.fileContext.expectedExecutionHostId &&
    runtimeEnvironmentId === runtimeTargetEnvironmentId(context.fileContext.target)
  )
}

export function getPreclassifiedMarkdownPreviewFile(
  filePath: string,
  files: readonly ClassifiedMarkdownDropFile[] | undefined,
  worktreePath: string | undefined
): { filePath: string; relativePath: string } | null {
  const classified = files?.find((file) => file.filePath === filePath)
  return classified
    ? {
        filePath,
        relativePath: getRelativePathForEditorFileDrop(
          filePath,
          worktreePath,
          classified.escapesWorktree
        )
      }
    : null
}

export function sourceContextMatchesMarkdownPreview(
  sourceContext: EditorFileDropContext,
  markdownPreview: MarkdownPreviewDrop
): boolean {
  return (
    runtimeTargetEnvironmentId(sourceContext.fileContext.target) ===
      markdownPreview.runtimeEnvironmentId &&
    sourceContext.fileContext.expectedExecutionHostId === markdownPreview.expectedExecutionHostId &&
    sourceContext.fileContext.expectedSshConnectionGeneration ===
      markdownPreview.expectedSshConnectionGeneration
  )
}
