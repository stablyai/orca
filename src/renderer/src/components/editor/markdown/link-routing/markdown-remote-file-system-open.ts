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
import { downloadAndOpenRemoteTerminalFile } from '@/components/terminal-pane/links/files/terminal-remote-file-download-open'
import { relativePathInsideRoot } from '../../../../../../shared/file-access/cross-platform-path'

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

/** Stream a remote Markdown file link from its owning host and hand the downloaded copy to this client's default app. */
export async function openRemoteMarkdownFileWithSystemDefault({
  sourceOwner,
  sourceWorktreeId,
  worktreeRoot,
  absolutePath,
  openInEditor,
  isCurrent = () => true
}: {
  sourceOwner: Extract<HttpLinkSourceOwner, { kind: 'runtime' | 'ssh' }>
  sourceWorktreeId: string | null
  worktreeRoot: string | null
  absolutePath: string
  openInEditor: (() => void) | null
  isCurrent?: () => boolean
}): Promise<void> {
  if (!sourceWorktreeId) {
    if (isCurrent()) {
      toast.error(missingFileMessage(absolutePath))
    }
    return
  }

  if (sourceOwner.kind === 'runtime') {
    const fileContext: RuntimeFileOperationArgs = {
      target: runtimeTargetForOwnerEnvironment(sourceOwner.runtimeEnvironmentId),
      worktreeId: sourceWorktreeId,
      worktreePath: worktreeRoot
    }
    const insideWorktree =
      worktreeRoot !== null && relativePathInsideRoot(worktreeRoot, absolutePath) !== null
    if (insideWorktree) {
      try {
        const stats = await statRuntimePath(fileContext, absolutePath)
        if (!isCurrent()) {
          return
        }
        if (stats.isDirectory) {
          toast.error(directoryMessage(absolutePath))
          return
        }
      } catch (error) {
        if (isCurrent()) {
          toast.error(extractIpcErrorMessage(error, missingFileMessage(absolutePath)))
        }
        return
      }
      await downloadAndOpenRemoteTerminalFile(fileContext, absolutePath, { isCurrent })
      return
    }
    try {
      const resolved = await resolveHostWorkspaceFile(fileContext, absolutePath, {
        hostFileOnly: true,
        openWithSystemDefault: true
      })
      if (!isCurrent()) {
        return
      }
      if (!resolved) {
        toast.error(missingFileMessage(absolutePath))
        return
      }
      if (resolved.kind === 'grant') {
        const opened = await downloadAndOpenRemoteTerminalFile(fileContext, resolved.absolutePath, {
          grant: hostGrantedEditorFields(resolved),
          isCurrent
        })
        if (!opened && isCurrent()) {
          openInEditor?.()
        }
        return
      }
      if (resolved.kind === 'host') {
        if (resolved.isDirectory) {
          toast.error(directoryMessage(resolved.absolutePath))
          return
        }
        await downloadAndOpenRemoteTerminalFile(
          {
            ...fileContext,
            worktreeId: resolved.worktreeId,
            worktreePath: resolved.worktreePath
          },
          resolved.absolutePath,
          { isCurrent }
        )
        return
      }
      toast.error(missingFileMessage(absolutePath))
    } catch (error) {
      if (isCurrent()) {
        toast.error(extractIpcErrorMessage(error, missingFileMessage(absolutePath)))
      }
    }
    return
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
      return
    }
    if (stats.isDirectory) {
      toast.error(directoryMessage(absolutePath))
      return
    }
  } catch (error) {
    if (isCurrent()) {
      toast.error(extractIpcErrorMessage(error, missingFileMessage(absolutePath)))
    }
    return
  }
  await downloadAndOpenRemoteTerminalFile(sshFileContext, absolutePath, { isCurrent })
}
