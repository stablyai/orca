import { toast } from 'sonner'
import { captureEditorFileDropContext } from '@/components/editor/file-drop/editor-file-drop-ownership'
import { captureEditorFileDropOpen } from '@/components/editor/file-drop/editor-dropped-file-open'
import type { ClassifiedMarkdownDropFile } from '@/components/editor/file-drop/editor-file-drop-routing'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { basename } from '@/lib/path'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { EditorFileDropContext } from '@/components/editor/file-drop/editor-file-drop-ownership'
import type { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'

type TerminalDropOwner = NonNullable<ReturnType<typeof captureTerminalDropTransportOwner>>

export function isTerminalMarkdownDropPath(path: string): boolean {
  return basename(path).toLowerCase().endsWith('.md')
}

function sourceStampMatchesContext(
  source: WorkspaceFileDragSource,
  context: EditorFileDropContext
): boolean {
  const sourceHost = parseExecutionHostId(source.executionHostId)
  const sourceRuntimeEnvironmentId =
    source.runtimeEnvironmentId ??
    (sourceHost?.kind === 'runtime' ? sourceHost.environmentId : null)
  return (
    Boolean(sourceHost) &&
    (sourceHost?.kind === 'runtime' ? 'local' : source.executionHostId) ===
      context.fileContext.expectedExecutionHostId &&
    sourceRuntimeEnvironmentId === runtimeTargetEnvironmentId(context.fileContext.target)
  )
}

function sourceContextMatchesDestination(
  sourceContext: EditorFileDropContext,
  owner: TerminalDropOwner
): boolean {
  const { fileContext } = sourceContext
  const expectedSshTargetId = 'expectedSshTargetId' in owner ? owner.expectedSshTargetId : undefined
  const expectedSshConnectionGeneration =
    'expectedSshConnectionGeneration' in owner ? owner.expectedSshConnectionGeneration : undefined
  return (
    fileContext.expectedExecutionHostId === owner.expectedExecutionHostId &&
    runtimeTargetEnvironmentId(fileContext.target) === owner.runtimeEnvironmentId &&
    fileContext.expectedSshTargetId === expectedSshTargetId &&
    fileContext.expectedSshConnectionGeneration === expectedSshConnectionGeneration
  )
}

function sourceContextIsCurrent(context: EditorFileDropContext): boolean {
  try {
    context.assertCurrent?.()
    return true
  } catch {
    return false
  }
}

function sourceRouteIsCurrent(
  source: WorkspaceFileDragSource | null | undefined,
  sourceContext: EditorFileDropContext | null,
  canClassifySource: boolean
): boolean {
  return (
    source === undefined ||
    Boolean(source && sourceContext && canClassifySource && sourceContextIsCurrent(sourceContext))
  )
}

export function captureTerminalMarkdownDrop({
  worktreeId,
  source,
  owner,
  isPaneCurrent
}: {
  readonly worktreeId: string
  /** Undefined means an OS drop; null means an internal drop with no trusted source stamp. */
  readonly source?: WorkspaceFileDragSource | null
  readonly owner: ReturnType<typeof captureTerminalDropTransportOwner>
  readonly isPaneCurrent: () => boolean
}) {
  const sourceContext = source ? captureEditorFileDropContext(source.workspaceId, true) : null
  const canClassifySource = Boolean(
    source &&
    sourceContext?.worktreePath &&
    owner &&
    sourceStampMatchesContext(source, sourceContext) &&
    sourceContextMatchesDestination(sourceContext, owner)
  )
  const isCurrent = () => {
    if (!isPaneCurrent()) {
      return false
    }
    if (!sourceRouteIsCurrent(source, sourceContext, canClassifySource)) {
      return false
    }
    try {
      owner?.assertCurrent()
      return true
    } catch (error) {
      toast.error(terminalFileDropErrorMessage(error, 'drop'))
      return false
    }
  }
  const open =
    owner &&
    (source === undefined || Boolean(source && sourceContext && canClassifySource)) &&
    captureEditorFileDropOpen(
      {
        worktreeId,
        markdownPreview: {
          runtimeEnvironmentId: owner.runtimeEnvironmentId,
          expectedExecutionHostId: owner.expectedExecutionHostId,
          expectedSshConnectionGeneration:
            'expectedSshConnectionGeneration' in owner
              ? owner.expectedSshConnectionGeneration
              : undefined,
          isCurrent
        }
      },
      source ?? undefined,
      source ? (sourceContext ?? undefined) : undefined
    )
  const statContext: RuntimeFileOperationArgs = {
    target: { kind: 'local' },
    worktreeId: null,
    worktreePath: null
  }

  return async (paths: string[]) => {
    const terminalPaths: string[] = []
    const previewPaths: string[] = []
    const preclassifiedMarkdownFiles: ClassifiedMarkdownDropFile[] = []
    for (const path of paths) {
      if (!isTerminalMarkdownDropPath(path)) {
        terminalPaths.push(path)
        continue
      }
      if (!isCurrent()) {
        break
      }
      if (source !== undefined) {
        if (!source || !sourceContext || !canClassifySource) {
          break
        }
        try {
          const stat = await statUserOpenedPath(sourceContext.fileContext, path)
          if (!isCurrent()) {
            break
          }
          if (stat.isDirectory) {
            terminalPaths.push(path)
          } else {
            previewPaths.push(path)
            preclassifiedMarkdownFiles.push({
              filePath: path,
              escapesWorktree: stat.escapesWorktree
            })
          }
        } catch (error) {
          if (!isCurrent()) {
            break
          }
          toast.error(terminalFileDropErrorMessage(error, 'drop'))
          terminalPaths.push(path)
        }
        continue
      }
      try {
        // A directory named like a Markdown file still belongs to the terminal.
        const stat = await statUserOpenedPath(statContext, path)
        if (stat.isDirectory) {
          terminalPaths.push(path)
        } else {
          previewPaths.push(path)
        }
      } catch (error) {
        toast.error(terminalFileDropErrorMessage(error, 'drop'))
      }
    }
    return {
      isCurrent,
      terminalPaths,
      openPreview: async () => {
        if (open) {
          await open(
            previewPaths,
            preclassifiedMarkdownFiles.length ? { preclassifiedMarkdownFiles } : undefined
          )
        }
      }
    }
  }
}
