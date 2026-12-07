import { toast } from 'sonner'

import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { captureTerminalDropTarget, getCurrentTerminalDropTransport } from './terminal-drop-target'
import { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { resolveAgentStagingWorktreePath } from '@/runtime/files/imports/agent-file-staging'
import { isWorktreeUsingLocalWslRuntime } from './terminal-drop-local-wsl'
import { deliverNativeTerminalFileDrop } from './terminal-native-file-drop'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'
import { captureTerminalMarkdownDrop } from './terminal-markdown-drop'

export type NativeTerminalFileDropArgs = {
  manager: PaneManager
  paneTransports: Map<number, PtyTransport>
  worktreeId: string
  tabId: string
  cwd: string | undefined
  pane: { id: number; leafId: string }
  paths: string[]
  readonly altKey?: boolean
  readonly isPaneCurrent?: () => boolean
}

/** Capture before preparation so asynchronous work cannot choose a replacement PTY. */
export function captureNativeTerminalFileDrop(
  args: Omit<NativeTerminalFileDropArgs, 'paths'>
): (paths: string[]) => Promise<void> {
  try {
    return captureNativeTerminalFileDropDestination(args)
  } catch (err) {
    toast.error(terminalFileDropErrorMessage(err, 'drop'))
    return async () => undefined
  }
}

export async function handleNativeTerminalFileDrop(
  args: NativeTerminalFileDropArgs
): Promise<void> {
  await captureNativeTerminalFileDrop(args)(args.paths)
}

function captureNativeTerminalFileDropDestination(
  args: Omit<NativeTerminalFileDropArgs, 'paths'>
): (paths: string[]) => Promise<void> {
  const { manager, paneTransports, worktreeId, tabId, cwd, pane, altKey, isPaneCurrent } = args
  const transport = paneTransports.get(pane.id)
  if (!transport) {
    return async () => undefined
  }
  const dropTarget = captureTerminalDropTarget(pane, transport)
  const state = useAppStore.getState()
  const owner = captureTerminalDropTransportOwner(transport)
  const worktreePath = resolveAgentStagingWorktreePath(
    worktreeId,
    owner?.runtimeEnvironmentId ? undefined : cwd,
    owner?.executionHostId,
    owner?.runtimeEnvironmentId
  )
  if (!worktreePath) {
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.drop.handler.ce8248b835',
        'Worktree path not available.'
      )
    )
    return async () => undefined
  }
  const localWslDrop = isWorktreeUsingLocalWslRuntime(state, worktreeId)
  const isCurrent = () =>
    (isPaneCurrent?.() ?? true) &&
    Boolean(getCurrentTerminalDropTransport(manager, paneTransports, dropTarget))
  const prepareMarkdown = altKey
    ? captureTerminalMarkdownDrop({ worktreeId, worktreePath, owner, isPaneCurrent: isCurrent })
    : undefined
  return async (paths) => {
    if (!paths.length || !isCurrent()) {
      return
    }
    try {
      owner?.assertCurrent()
      const markdown = prepareMarkdown ? await prepareMarkdown(paths) : undefined
      const terminalPaths = markdown?.terminalPaths ?? paths
      if (terminalPaths.length && isCurrent()) {
        try {
          owner?.assertCurrent()
          await deliverNativeTerminalFileDrop({
            manager,
            paneTransports,
            worktreeId,
            tabId,
            pane,
            dataPaths: terminalPaths,
            dropTarget,
            owner,
            worktreePath,
            localWslDrop
          })
        } catch (err) {
          toast.error(terminalFileDropErrorMessage(err, 'drop'))
        }
      }
      await markdown?.openPreview()
    } catch (err) {
      toast.error(terminalFileDropErrorMessage(err, 'drop'))
    }
  }
}
