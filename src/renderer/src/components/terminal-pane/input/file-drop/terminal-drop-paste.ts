import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store/index'
import { layoutContainsLeafId } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'
import type { captureTerminalDropTarget } from './terminal-drop-target'
import { getCurrentTerminalDropTransport } from './terminal-drop-target'
import { writeTerminalDropPathsToCapturedTarget } from './terminal-drop-path-writer'
import { showTerminalDropWriteFailure } from './terminal-drop-write-failure'
import { reportUnpastedTerminalDropUploads } from './terminal-drop-upload-report'
import { recordTerminalUserInputForLeaf } from '../terminal-input-activity'
import { recordRecentTerminalImage } from '../recent-terminal-images'

/** Everything a drop flow needs to reach the terminal it was dropped on. */
export type NativeDropFlowArgs = {
  dataPaths: string[]
  dropTarget: ReturnType<typeof captureTerminalDropTarget>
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

export async function pasteResolvedDropPaths(
  args: NativeDropFlowArgs & {
    paths: string[]
    uploaded?: boolean
    previewPaths?: readonly string[]
    targetShell: 'posix' | 'windows'
  }
): Promise<void> {
  args.assertCurrent?.()
  const writeResult = await writeTerminalDropPathsToCapturedTarget({
    dropTarget: args.dropTarget,
    manager: args.manager,
    paneTransports: args.paneTransports,
    paths: args.paths,
    targetShell: args.targetShell
  })
  if (args.uploaded && writeResult.failureReason === 'target-stale') {
    const layoutRoot = useAppStore.getState().terminalLayoutsByTabId[args.tabId]?.root ?? null
    reportUnpastedTerminalDropUploads(
      args.paths.slice(writeResult.pathsWritten),
      layoutContainsLeafId(layoutRoot, args.pane.leafId)
    )
  } else {
    showTerminalDropWriteFailure(writeResult.failureReason)
  }
  if (writeResult.sentAnyPath) {
    recordTerminalUserInputForLeaf(args.tabId, args.pane.leafId)
    if (
      args.previewPaths &&
      getCurrentTerminalDropTransport(args.manager, args.paneTransports, args.dropTarget)
    ) {
      const pane = args.manager
        .getPanes()
        .find((candidate) => candidate.leafId === args.pane.leafId)
      if (pane) {
        for (const path of args.previewPaths.slice(0, writeResult.pathsWritten)) {
          recordRecentTerminalImage(pane.terminal, path)
        }
      }
    }
  }
}
