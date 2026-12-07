import { toast } from 'sonner'
import { captureEditorFileDropOpen } from '@/components/editor/file-drop/editor-dropped-file-open'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { basename } from '@/lib/path'
import type { WorkspaceFileDragSource } from '@/lib/files/drop/workspace-file-drag'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'

export function isTerminalMarkdownDropPath(path: string): boolean {
  return basename(path).toLowerCase().endsWith('.md')
}

export function captureTerminalMarkdownDrop({
  worktreeId,
  worktreePath,
  source,
  owner,
  isPaneCurrent
}: {
  readonly worktreeId: string
  readonly worktreePath: string
  readonly source?: WorkspaceFileDragSource
  readonly owner: ReturnType<typeof captureTerminalDropTransportOwner>
  readonly isPaneCurrent: () => boolean
}) {
  const isCurrent = () => {
    if (!isPaneCurrent()) {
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
      source
    )
  const statContext: RuntimeFileOperationArgs =
    source && owner
      ? {
          ...owner,
          target: owner.runtimeEnvironmentId
            ? { kind: 'environment', environmentId: owner.runtimeEnvironmentId }
            : { kind: 'local' },
          connectionId: owner.connectionId ?? undefined,
          worktreeId,
          worktreePath
        }
      : { target: { kind: 'local' }, worktreeId: null, worktreePath: null }

  return async (paths: string[]) => {
    const terminalPaths: string[] = []
    const previewPaths: string[] = []
    for (const path of paths) {
      if (!isTerminalMarkdownDropPath(path)) {
        terminalPaths.push(path)
        continue
      }
      if (!isCurrent()) {
        break
      }
      try {
        if (source && !owner) {
          continue
        }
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
          await open(previewPaths)
        }
      }
    }
  }
}
