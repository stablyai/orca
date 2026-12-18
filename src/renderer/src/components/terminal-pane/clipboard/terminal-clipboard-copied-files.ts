import { toast } from 'sonner'
import type { RefObject } from 'react'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { resolveAgentStagingWorktreePath } from '@/runtime/files/imports/agent-file-staging'
import { getNativeFileDropRejectionMessage } from '@/lib/files/drop/native-file-drop-rejection-message'
import { prepareOsFileDropPaths } from '@/lib/files/drop/os-file-drop-preparation'
import type { PtyTransport } from '../pty-transport/pty-transport-types'
import type { TerminalClipboardCopiedFiles } from './terminal-clipboard-paste'
import {
  captureNativeTerminalFileDrop,
  type NativeTerminalFileDropArgs
} from '../input/file-drop/terminal-native-file-drop-destination'
import {
  getLocalWslDropTarget,
  toLocalWslDropPath
} from '../input/file-drop/terminal-drop-local-wsl'

/** Paste copied files like an OS drop on the pane: temp copies, SSH/runtime uploads, shell quoting. */
export function createTerminalClipboardCopiedFiles(
  args: Omit<NativeTerminalFileDropArgs, 'manager' | 'paneTransports' | 'paths'> & {
    managerRef: RefObject<PaneManager | null>
    paneTransportsRef: RefObject<Map<number, PtyTransport>>
  }
): TerminalClipboardCopiedFiles {
  const { managerRef, paneTransportsRef, ...destination } = args
  return {
    hasImage: window.api.ui.clipboardHasImage,
    paste: async (paths) => {
      const manager = managerRef.current
      if (!manager) {
        return
      }
      const deliver = captureNativeTerminalFileDrop({
        ...destination,
        manager,
        paneTransports: paneTransportsRef.current
      })
      const prepared = await prepareOsFileDropPaths(paths, 'agent')
      for (const failure of prepared.failures) {
        const message = getNativeFileDropRejectionMessage(failure)
        toast.error(message.title, { description: message.description })
      }
      await deliver(prepared.paths)
    },
    toPaneShellPath: (path) => {
      const worktreePath = resolveAgentStagingWorktreePath(
        args.worktreeId,
        args.cwd,
        LOCAL_EXECUTION_HOST_ID
      )
      const wsl = worktreePath
        ? getLocalWslDropTarget(useAppStore.getState(), args.worktreeId, worktreePath)
        : null
      return wsl ? toLocalWslDropPath(path, wsl) : path
    }
  }
}
