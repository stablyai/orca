import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { parseWslUncPath, toWindowsWslPath } from '../../../../../../shared/file-access/wsl-paths'
import { holdTerminalPaneMount } from '../../layout/split/terminal-pane-split-request-routing'
import { openWorktreeScopedToast } from '@/lib/worktree-scoped-toast'
import { reportTerminalDropUploadSkipsAndFailures } from './terminal-drop-upload-report'
import { describeDropWorkspaceIfInactive } from './terminal-drop-workspace-label'
import { pasteResolvedDropPaths, type NativeDropFlowArgs } from './terminal-drop-paste'
import { uploadRuntimeDropPaths } from './terminal-runtime-drop-upload'
import { resolveTerminalDropTargetShell } from './terminal-drop-shell'
import type { TerminalTargetShell } from '../../../../../../shared/shell/launch/shell-path-quoting'
import type { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { toLocalWslDropPath } from './terminal-drop-local-wsl'
import type { LocalWslDropTarget } from './terminal-drop-local-wsl'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'

type NativeDropDeliveryArgs = NativeDropFlowArgs & {
  owner: ReturnType<typeof captureTerminalDropTransportOwner>
  worktreeId: string
  localWslDrop: LocalWslDropTarget | null
}

export async function deliverNativeTerminalFileDrop(args: NativeDropDeliveryArgs): Promise<void> {
  // Parking the hidden pane mid-upload would drop the transport its paths are for.
  const releaseMount = holdTerminalPaneMount(args.tabId, args.worktreeId)
  try {
    await deliverToMountedPane(args)
  } finally {
    releaseMount()
  }
}

async function deliverToMountedPane(args: NativeDropDeliveryArgs): Promise<void> {
  const {
    manager,
    paneTransports,
    worktreeId,
    tabId,
    pane,
    dataPaths,
    dropTarget,
    typedAtDrop,
    owner,
    worktreePath,
    localWslDrop
  } = args
  const targetShell = resolveTerminalDropTargetShell({
    runtimeEnvironmentId: owner?.runtimeEnvironmentId,
    worktreePath,
    connectionId: owner?.connectionId,
    worktreeId,
    tabId,
    leafId: pane.leafId,
    transport: dropTarget.transport
  })
  if (owner?.runtimeEnvironmentId) {
    await uploadRuntimeDropPaths({
      dataPaths,
      dropTarget,
      typedAtDrop,
      manager,
      paneTransports,
      pane,
      tabId,
      worktreeId,
      worktreePath,
      ...owner,
      runtimeEnvironmentId: owner.runtimeEnvironmentId,
      targetShell
    })
    return
  }

  const connectionId = owner?.connectionId
  if (connectionId === undefined) {
    toast.error(
      translate(
        'auto.components.terminal.pane.terminal.drop.handler.0c77693641',
        'Worktree not ready — try again in a moment.'
      )
    )
    return
  }
  const isRemote = connectionId !== null

  if (!isRemote) {
    await pasteLocalDropPaths({
      dataPaths,
      dropTarget,
      typedAtDrop,
      localWslDrop,
      manager,
      paneTransports,
      pane,
      assertCurrent: owner?.assertCurrent,
      tabId,
      targetShell: localWslDrop ? 'posix' : targetShell,
      worktreePath
    })
    return
  }

  await uploadRemoteDropPaths({
    ...owner,
    connectionId,
    dataPaths,
    dropTarget,
    typedAtDrop,
    manager,
    paneTransports,
    pane,
    tabId,
    targetShell,
    worktreeId,
    worktreePath
  })
}

async function pasteLocalDropPaths(
  args: NativeDropFlowArgs & {
    localWslDrop: LocalWslDropTarget | null
    targetShell: TerminalTargetShell
  }
): Promise<void> {
  // Local WSL shells need distro-aware POSIX paths despite their Windows host.
  const wsl = parseWslUncPath(args.worktreePath)
  if (wsl) {
    try {
      const { resolvedPaths, skipped, failed } = await window.api.fs.resolveDroppedPathsForAgent({
        paths: args.dataPaths,
        worktreePath: args.worktreePath
      })
      await pasteResolvedDropPaths({
        ...args,
        paths: resolvedPaths,
        targetShell: 'posix',
        previewPaths: resolvedPaths.map((path) => toWindowsWslPath(path, wsl.distro))
      })
      reportTerminalDropUploadSkipsAndFailures(skipped, failed)
    } catch (err) {
      toast.error(terminalFileDropErrorMessage(err, 'resolve'))
    }
    return
  }

  // Keep non-WSL local paths in place; trailing spaces separate multiple dropped paths.
  const { localWslDrop } = args
  await pasteResolvedDropPaths({
    ...args,
    paths: localWslDrop
      ? args.dataPaths.map((path) => toLocalWslDropPath(path, localWslDrop))
      : args.dataPaths,
    targetShell: args.targetShell,
    previewPaths: args.dataPaths
  })
}

async function uploadRemoteDropPaths(
  args: NativeDropFlowArgs & {
    connectionId: string
    targetShell: TerminalTargetShell
    worktreeId: string
  }
): Promise<void> {
  const message = translate(
    'auto.components.terminal.pane.terminal.drop.handler.uploadingFilesToRemote',
    'Uploading {{count}} files to remote…',
    { count: args.dataPaths.length, defaultValue_one: 'Uploading {{count}} file to remote…' }
  )
  const pending = openWorktreeScopedToast({
    worktreeId: args.worktreeId,
    show: (id) => (id === undefined ? toast.loading(message) : toast.loading(message, { id }))
  })
  try {
    const { resolvedPaths, skipped, failed } = await window.api.fs.resolveDroppedPathsForAgent({
      paths: args.dataPaths,
      worktreePath: args.worktreePath,
      connectionId: args.connectionId,
      expectedExecutionHostId: args.expectedExecutionHostId,
      expectedSshTargetId: args.expectedSshTargetId,
      expectedSshConnectionGeneration: args.expectedSshConnectionGeneration
    })
    await pasteResolvedDropPaths({
      ...args,
      paths: resolvedPaths,
      uploaded: true,
      targetShell: args.targetShell
    })
    reportTerminalDropUploadSkipsAndFailures(
      skipped,
      failed,
      describeDropWorkspaceIfInactive(args.worktreeId, args.worktreePath)
    )
  } catch (err) {
    toast.error(terminalFileDropErrorMessage(err, 'upload'), {
      description: describeDropWorkspaceIfInactive(args.worktreeId, args.worktreePath)
    })
  } finally {
    pending.close()
  }
}
