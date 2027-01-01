import { toast } from 'sonner'

import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { stageClientFilesForAgent } from '@/runtime/files/imports/agent-file-staging'
import { showUploadProgressToast } from '@/lib/files/upload/upload-progress-toast'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { hasControlByte } from '#shared/shell/launch/startup-command-submission'
import type { TerminalTargetShell } from '#shared/shell/launch/shell-path-quoting'
import { parseWslUncPath, toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { layoutContainsLeafId } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import { holdTerminalPaneMount } from '../../layout/split/terminal-pane-split-request-routing'
import { hasTerminalDraftSince, recordTerminalUntypedInput } from '../terminal-typed-input'
import {
  reportTerminalDropUploadSkipsAndFailures,
  reportUnpastedTerminalDropUploads
} from './terminal-drop-upload-report'
import {
  type captureTerminalDropTarget,
  getCurrentTerminalDropTransport
} from './terminal-drop-target'
import { resolveTerminalDropTargetShell } from './terminal-drop-shell'
import { writeTerminalDropPathsToCapturedTarget } from './terminal-drop-path-writer'
import { showTerminalDropWriteFailure } from './terminal-drop-write-failure'
import type { captureTerminalDropTransportOwner } from './terminal-drop-transport-owner'
import { toLocalWslDropPath } from './terminal-drop-local-wsl'
import type { LocalWslDropTarget } from './terminal-drop-local-wsl'
import { terminalFileDropErrorMessage } from './terminal-native-file-drop-error'
import { recordRecentTerminalImage } from '../recent-terminal-images'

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
    worktreePath
  })
}

type NativeDropFlowArgs = {
  dataPaths: string[]
  dropTarget: ReturnType<typeof captureTerminalDropTarget>
  typedAtDrop: number | undefined
  manager: PaneManager
  paneTransports: Map<number, PtyTransport>
  pane: { id: number; leafId: string }
  tabId: string
  worktreePath: string
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
  expectedExecutionHostId?: 'local' | `ssh:${string}`
  assertCurrent?: () => void
}

async function uploadRuntimeDropPaths(
  args: NativeDropFlowArgs & {
    runtimeEnvironmentId: string
    worktreeId: string
    targetShell: TerminalTargetShell
  }
): Promise<void> {
  const progress = showUploadProgressToast(
    translate(
      'auto.components.terminal.pane.terminal.drop.handler.uploadingFiles',
      'Uploading {{count}} files to runtime…',
      { count: args.dataPaths.length, defaultValue_one: 'Uploading {{count}} file to runtime…' }
    )
  )
  try {
    const { staged, skipped, failed } = await stageClientFilesForAgent(
      {
        // Use the destination worktree’s owner, which may differ from the focused sidebar host.
        runtimeEnvironmentId: args.runtimeEnvironmentId,
        worktreeId: args.worktreeId,
        worktreePath: args.worktreePath,
        expectedExecutionHostId: args.expectedExecutionHostId,
        expectedSshTargetId: args.expectedSshTargetId,
        expectedSshConnectionGeneration: args.expectedSshConnectionGeneration
      },
      args.dataPaths,
      args.assertCurrent,
      { transfer: progress }
    )
    // Cancel puts nothing in the terminal, even when it lands after the last file finished.
    if (progress.signal.aborted) {
      return
    }
    // The upload is over, so Cancel can no longer apply mid-paste.
    progress.close()
    await pasteResolvedDropPaths({
      ...args,
      paths: staged.map(({ hostPath }) => hostPath),
      uploaded: true
    })
    reportTerminalDropUploadSkipsAndFailures(skipped, failed)
  } catch (err) {
    if (!progress.signal.aborted) {
      toast.error(terminalFileDropErrorMessage(err, 'upload'))
    }
  } finally {
    progress.close()
  }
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
  }
): Promise<void> {
  const pending = toast.loading(
    translate(
      'auto.components.terminal.pane.terminal.drop.handler.uploadingFilesToRemote',
      'Uploading {{count}} files to remote…',
      { count: args.dataPaths.length, defaultValue_one: 'Uploading {{count}} file to remote…' }
    )
  )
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
    reportTerminalDropUploadSkipsAndFailures(skipped, failed)
  } catch (err) {
    toast.error(terminalFileDropErrorMessage(err, 'upload'))
  } finally {
    toast.dismiss(pending)
  }
}

export function reportUnpastedDropUploads(
  { tabId, pane }: Pick<NativeDropFlowArgs, 'tabId' | 'pane'>,
  paths: string[]
): void {
  const layoutRoot = useAppStore.getState().terminalLayoutsByTabId[tabId]?.root ?? null
  reportUnpastedTerminalDropUploads(paths, layoutContainsLeafId(layoutRoot, pane.leafId))
}

async function pasteResolvedDropPaths(
  args: NativeDropFlowArgs & {
    paths: string[]
    uploaded?: boolean
    previewPaths?: readonly string[]
    targetShell: TerminalTargetShell
  }
): Promise<void> {
  args.assertCurrent?.()
  const writeResult = await writeTerminalDropPathsToCapturedTarget({
    dropTarget: args.dropTarget,
    manager: args.manager,
    paneTransports: args.paneTransports,
    paths: args.paths,
    targetShell: args.targetShell,
    waitsForReconnect: args.uploaded,
    // The cursor may have moved during the upload, so pasting now could split the draft.
    hasTypedDraft: args.uploaded
      ? () =>
          hasTerminalDraftSince(
            args.tabId,
            args.pane.leafId,
            args.dropTarget.transport,
            args.typedAtDrop
          )
      : undefined
  })
  const unpastable =
    writeResult.failureReason === 'target-stale' || writeResult.failureReason === 'draft-typed'
  if (args.uploaded && (unpastable || writeResult.skippedControlPaths)) {
    // Staging can commit paths we cannot safely send to the terminal.
    const written = new Set(writeResult.writtenIndices)
    const unpasted = unpastable
      ? args.paths.filter((_, index) => !written.has(index))
      : args.paths.filter(hasControlByte)
    reportUnpastedDropUploads(args, unpasted)
  }
  showTerminalDropWriteFailure(writeResult)
  if (writeResult.writtenIndices.length > 0) {
    recordTerminalUntypedInput(args.tabId, args.pane.leafId, args.dropTarget.transport)
    if (
      args.previewPaths &&
      getCurrentTerminalDropTransport(args.manager, args.paneTransports, args.dropTarget)
    ) {
      const pane = args.manager
        .getPanes()
        .find((candidate) => candidate.leafId === args.pane.leafId)
      if (pane) {
        for (const index of writeResult.writtenIndices) {
          recordRecentTerminalImage(pane.terminal, args.previewPaths[index])
        }
      }
    }
  }
}
