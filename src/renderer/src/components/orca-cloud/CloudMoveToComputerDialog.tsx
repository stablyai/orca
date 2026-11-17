// "Move to this computer" confirm dialog: mounted once in App. Once the move starts, its progress
// and result are the progress card in the notification stack (CloudMoveProgressCard).
import React, { useRef } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { runOrcaCloudTransferToLocal } from '@/lib/orca-cloud-transfer-flow'
import { reapplyOrcaCloudTransfer } from '@/lib/orca-cloud-transfer-reapply'
import {
  closeMoveToThisComputer,
  effectiveArchiveAfter,
  setMoveArchiveAfter,
  useCloudMoveState,
  type CloudMoveState
} from '@/lib/orca-cloud/orca-cloud-move-store'
import { useAppStore } from '@/store'
import { focusTerminalTabSurface } from '@/components/terminal-pane/input/focus/focus-terminal-tab-surface'
import { runArchiveCloudWorkspace } from './cloud-workspace-actions'
import { returnFocusToWorkspace } from './cloud-focus-return'
import { CloudMoveToComputerView, type CloudMoveConflicts } from './CloudMoveToComputerView'
import { cloudMoveTitle } from './cloud-move-copy'

/** "Apply changes again" for a failed apply or a partial result on an existing local worktree. */
export function cloudMoveReapplyFor(state: CloudMoveState): (() => void) | undefined {
  if (state.stage === 'failed' && state.retry && state.localWorktreeId) {
    const { retry, localWorktreeId } = state
    return () =>
      void reapplyOrcaCloudTransfer({
        workspaceId: state.workspaceId,
        name: state.name,
        localWorktreeId,
        prepared: retry.prepared,
        worktreePath: retry.worktreePath,
        archiveAfter: state.archiveAfter,
        onArchive: archiveCloud
      })
  }
  if (state.stage === 'done' && state.finished.leftoverPatchDir) {
    return () =>
      void reapplyOrcaCloudTransfer({
        workspaceId: state.workspaceId,
        name: state.name,
        localWorktreeId: state.localWorktreeId,
        prepared: state.prepared,
        worktreePath: state.finished.worktreePath,
        archiveAfter: state.archiveAfter,
        onArchive: archiveCloud
      })
  }
  return undefined
}

function archiveCloud(workspaceId: string, name: string): void {
  void runArchiveCloudWorkspace(workspaceId, { name })
}

/** The dialog unmounts once the move starts; give focus back to the workspace, not <body>. */
function returnFocusAfterConfirm(): void {
  requestAnimationFrame(() =>
    returnFocusToWorkspace(useAppStore.getState().activeTabId, (tabId) =>
      focusTerminalTabSurface(tabId, null, { onlyIfFocusUnclaimed: true })
    )
  )
}

/** Starts the move (or Retry from the progress card). */
export function startCloudMove(
  state: Exclude<CloudMoveState, { stage: 'closed' }>,
  runningAgents: number
): void {
  void runOrcaCloudTransferToLocal(state.workspaceId, state.name, {
    archiveAfter:
      state.stage === 'confirm'
        ? state.archived === true || effectiveArchiveAfter(state.archiveAfter, runningAgents)
        : state.stage === 'running' || state.stage === 'failed'
          ? state.archiveAfter
          : false,
    onArchive: archiveCloud
  })
}

/** Mounted once in App; renders whatever move is open. */
export function CloudMoveToComputerDialogHost({
  conflictsFor,
  runningAgentsFor
}: {
  conflictsFor: (workspaceId: string) => CloudMoveConflicts
  runningAgentsFor: (workspaceId: string) => number
}): React.JSX.Element | null {
  const t = useTranslate()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const state = useCloudMoveState()
  // Only the confirm step is a dialog: the running move and its result are the progress card.
  if (state.stage !== 'confirm') {
    return null
  }
  const runningAgents = runningAgentsFor(state.workspaceId)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          closeMoveToThisComputer()
        }
      }}
    >
      <DialogContent
        className="top-[18vh] max-w-md translate-y-0"
        // Start on the title, not the primary action: Enter must not start a move.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          titleRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle ref={titleRef} tabIndex={-1}>
            {cloudMoveTitle(state, t)}
          </DialogTitle>
          <DialogDescription className="sr-only">
            {t('orcaCloudMove.description', 'Copy this cloud workspace to a local workspace.')}
          </DialogDescription>
        </DialogHeader>
        <CloudMoveToComputerView
          state={state}
          conflicts={conflictsFor(state.workspaceId)}
          runningAgents={runningAgents}
          now={0}
          onConfirm={() => {
            startCloudMove(state, runningAgents)
            returnFocusAfterConfirm()
          }}
          onArchiveAfterChange={setMoveArchiveAfter}
          onCancelMove={noop}
          onCancel={closeMoveToThisComputer}
          onClose={closeMoveToThisComputer}
          onOpenLocal={noop}
          onOpenFolder={noop}
          onArchiveCloud={noop}
        />
      </DialogContent>
    </Dialog>
  )
}

const noop = (): void => {}
