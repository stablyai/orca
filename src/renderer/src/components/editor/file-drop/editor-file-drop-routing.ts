import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  isPathInsideWorktree,
  toWorktreeRelativePath
} from '../../../../../shared/terminal/links/terminal-links'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import type { UserOpenedPathStat } from '@/lib/files/access/user-opened-local-path'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'
import type { ImportItemResult } from '../../../../../shared/file-import/filesystem-import-result'
import type { EditorFileDropContext } from './editor-file-drop-ownership'
import type { MarkdownPreviewDrop } from './editor-file-drop-destination'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type ClassifiedMarkdownDropFile = Pick<
  UserOpenedPathStat,
  'escapesWorktree' | 'isInsideWorkspace'
> & {
  readonly filePath: string
}

export function shouldUploadRemoteEditorFileDrop(
  target: RuntimeClientTarget,
  connectionId: string | null | undefined
): boolean {
  return target.kind === 'environment' || Boolean(connectionId?.trim())
}

export type EditorFileDropIneligibleFallback =
  | {
      readonly kind: 'source-paths'
      readonly paths: readonly string[]
      readonly isCurrent: () => boolean
    }
  | {
      readonly kind: 'staged-runtime-paths'
      readonly results: readonly ImportItemResult[]
      readonly isCurrent: () => boolean
    }

export type EditorFileDropOpenOptions = {
  readonly preclassifiedMarkdownFiles?: readonly ClassifiedMarkdownDropFile[]
  readonly onIneligible?: (fallback: EditorFileDropIneligibleFallback) => void
  readonly onAccepted?: () => void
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
  return classified?.isInsideWorkspace === true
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

export type MarkdownPreviewDropPreflightResult =
  | { status: 'ready'; previews: { filePath: string; relativePath: string }[] }
  | {
      status: 'ineligible'
      filePath: string
      reason: 'directory' | 'not-file' | 'outside-workspace' | 'stat-failed'
    }
  | { status: 'stale' }

export async function preflightMarkdownPreviewDropFiles({
  context,
  paths,
  isCurrent,
  preclassifiedMarkdownFiles,
  sourceContext
}: {
  readonly context: EditorFileDropContext
  readonly paths: readonly string[]
  readonly isCurrent: () => boolean
  readonly preclassifiedMarkdownFiles?: readonly ClassifiedMarkdownDropFile[]
  readonly sourceContext?: EditorFileDropContext
}): Promise<MarkdownPreviewDropPreflightResult> {
  const previews: { filePath: string; relativePath: string }[] = []
  for (const filePath of paths) {
    if (!isCurrent()) {
      return { status: 'stale' }
    }
    const preclassified = sourceContext
      ? getPreclassifiedMarkdownPreviewFile(
          filePath,
          preclassifiedMarkdownFiles,
          sourceContext.worktreePath
        )
      : null
    if (preclassified) {
      previews.push(preclassified)
      continue
    }
    try {
      const stat = await statUserOpenedPath(context.fileContext, filePath, {
        requireWorkspaceContainment: true
      })
      if (!isCurrent()) {
        return { status: 'stale' }
      }
      if (stat.isDirectory) {
        return { status: 'ineligible', filePath, reason: 'directory' }
      }
      if (stat.isFile !== true) {
        return { status: 'ineligible', filePath, reason: 'not-file' }
      }
      if (stat.isInsideWorkspace !== true) {
        return { status: 'ineligible', filePath, reason: 'outside-workspace' }
      }
      previews.push({
        filePath,
        relativePath: getRelativePathForEditorFileDrop(
          filePath,
          context.worktreePath,
          stat.escapesWorktree
        )
      })
    } catch {
      if (!isCurrent()) {
        return { status: 'stale' }
      }
      return { status: 'ineligible', filePath, reason: 'stat-failed' }
    }
  }
  return isCurrent() ? { status: 'ready', previews } : { status: 'stale' }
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
