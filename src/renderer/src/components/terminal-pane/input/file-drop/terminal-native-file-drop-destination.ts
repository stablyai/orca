import { toast } from 'sonner'

import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { captureTerminalDropTarget, getCurrentTerminalDropTransport } from './terminal-drop-target'
import { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { resolveAgentStagingWorktreePath } from '@/runtime/files/imports/agent-file-staging'
import { getLocalWslDropTarget } from './terminal-drop-local-wsl'
import { deliverNativeTerminalFileDrop } from './terminal-native-file-drop'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'
import { captureMarkdownDropPreview } from './terminal-markdown-drop-preview'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type NativeTerminalFileDropArgs = {
  manager: PaneManager
  paneTransports: Map<number, PtyTransport>
  worktreeId: string
  tabId: string
  cwd: string | undefined
  pane: { id: number; leafId: string }
  paths: string[]
}

/** Capture before preparation so asynchronous work cannot choose a replacement PTY. */
export function captureNativeTerminalFileDrop(
  args: Omit<NativeTerminalFileDropArgs, 'paths'>,
  drop?: { altKey: boolean; originalPath?: string }
): (paths: string[]) => Promise<void> {
  try {
    return captureNativeTerminalFileDropDestination(args, drop)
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
  args: Omit<NativeTerminalFileDropArgs, 'paths'>,
  drop?: { altKey: boolean; originalPath?: string }
): (paths: string[]) => Promise<void> {
  const { manager, paneTransports, worktreeId, tabId, cwd, pane } = args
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
  const localWslDrop = getLocalWslDropTarget(state, worktreeId, worktreePath)
  const host = owner && parseExecutionHostId(owner.executionHostId)
  const preview =
    drop?.altKey &&
    drop.originalPath &&
    owner &&
    host?.kind === 'local' &&
    owner.runtimeEnvironmentId === null
      ? captureMarkdownDropPreview(
          {
            workspaceId: worktreeId,
            executionHostId: owner.executionHostId,
            runtimeEnvironmentId: owner.runtimeEnvironmentId
          },
          drop.originalPath,
          worktreeId
        )
      : null
  return async (paths) => {
    if (!paths.length || !getCurrentTerminalDropTransport(manager, paneTransports, dropTarget)) {
      return
    }
    const current = () => {
      try {
        owner?.assertCurrent()
        return (
          Boolean(getCurrentTerminalDropTransport(manager, paneTransports, dropTarget)) &&
          resolveAgentStagingWorktreePath(
            worktreeId,
            owner?.runtimeEnvironmentId ? undefined : cwd,
            owner?.executionHostId,
            owner?.runtimeEnvironmentId
          ) === worktreePath
        )
      } catch {
        return false
      }
    }
    if (preview && paths.length === 1) {
      if (await preview.open(current)) {
        return
      }
      if (!current()) {
        return
      }
    }
    try {
      owner?.assertCurrent()
      await deliverNativeTerminalFileDrop({
        manager,
        paneTransports,
        worktreeId,
        tabId,
        pane,
        dataPaths: paths,
        dropTarget,
        owner,
        worktreePath,
        localWslDrop
      })
    } catch (err) {
      toast.error(terminalFileDropErrorMessage(err, 'drop'))
    }
  }
}
