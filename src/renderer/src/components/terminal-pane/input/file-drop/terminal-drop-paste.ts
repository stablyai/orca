import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store/index'
import { layoutContainsLeafId } from '#shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import type { captureTerminalDropTarget } from './terminal-drop-target'
import { getCurrentTerminalDropTransport } from './terminal-drop-target'
import { writeTerminalDropPathsToCapturedTarget } from './terminal-drop-path-writer'
import { showTerminalDropWriteFailure } from './terminal-drop-write-failure'
import { reportUnpastedTerminalDropUploads } from './terminal-drop-upload-report'
import { readTerminalTypedAt, recordTerminalUntypedInput } from '../terminal-typed-input'
import { hasControlByte } from '#shared/shell/launch/startup-command-submission'
import type { TerminalTargetShell } from '#shared/shell/launch/shell-path-quoting'
import { recordRecentTerminalImage } from '../recent-terminal-images'

/** Everything a drop flow needs to reach the terminal it was dropped on. */
export type NativeDropFlowArgs = {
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

export function reportUnpastedDropUploads(
  { tabId, pane }: Pick<NativeDropFlowArgs, 'tabId' | 'pane'>,
  paths: string[]
): void {
  const layoutRoot = useAppStore.getState().terminalLayoutsByTabId[tabId]?.root ?? null
  reportUnpastedTerminalDropUploads(paths, layoutContainsLeafId(layoutRoot, pane.leafId))
}

export async function pasteResolvedDropPaths(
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
          readTerminalTypedAt(args.tabId, args.pane.leafId, args.dropTarget.transport) !==
          args.typedAtDrop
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
