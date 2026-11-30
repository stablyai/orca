import type { LayoutClientVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type {
  CommandOf,
  LayoutApplyOutcome,
  LayoutCommand,
  LayoutEffects,
  LayoutRefusalCode
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { LayoutLiveContext } from './pane-admission/terminal-pane-admission'
import type { SessionHostPartitionOperations } from '../loading-store/workspace-sessions/session-host-partitions'
import type { DuplicatePtyPaneTransfer } from './pane-ownership/duplicate-pty-pane-repair'
import type {
  LayoutCommandPersistenceContext,
  LayoutCommandRuntime
} from './layout-command-persistence-ops'
import { loadedMainLayoutOwner } from '../../layout-owner/main-layout-owner-slot'

const layoutCommandPersistenceContext = Symbol('LayoutCommandPersistence')

function loadLayoutCommandPersistenceOps() {
  const preloaded = loadedMainLayoutOwner()?.layoutCommandPersistenceOps
  return preloaded ? Promise.resolve(preloaded) : import('./layout-command-persistence-ops')
}

export class LayoutCommandPersistence {
  readonly [layoutCommandPersistenceContext]: LayoutCommandPersistenceContext

  constructor(
    runtime: LayoutCommandRuntime,
    sessions: SessionHostPartitionOperations,
    writeLater?: () => void
  ) {
    this[layoutCommandPersistenceContext] = { runtime, sessions, writeLater }
  }

  /** Apply to every holder, routed first (local fallback); report routed effects only through onEffects. */
  async applyLayoutCommand(
    command: LayoutCommand,
    hostIds: readonly string[] = [],
    run: {
      admit?: (partitions?: readonly WorkspaceSessionState[]) => boolean
      live?: LayoutLiveContext
      visibility?: LayoutClientVisibility
      stopBeforeWrite?: (ptyIds: readonly string[]) => boolean
      onEffects?: (effects: LayoutEffects) => void
    } = {}
  ): Promise<LayoutApplyOutcome> {
    const ops = await loadLayoutCommandPersistenceOps()
    return ops.runApplyLayoutCommand(this[layoutCommandPersistenceContext], command, hostIds, run)
  }

  /** Atomically rename across partitions; no panes change, so binding generations/fences stay put. */
  async applyEditorFileRenamesAcrossPartitions(
    batches: readonly { hostId: string; command: CommandOf<'renameEditorFiles'> }[]
  ): Promise<LayoutApplyOutcome> {
    const ops = await loadLayoutCommandPersistenceOps()
    return ops.runApplyEditorFileRenamesAcrossPartitions(
      this[layoutCommandPersistenceContext],
      batches
    )
  }

  /** Persist partition renames together and return per-tab refusals. */
  async applyTabRenames(
    batches: readonly { hostId: string; renames: readonly CommandOf<'renameTab'>[] }[]
  ): Promise<{ rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[]> {
    const ops = await loadLayoutCommandPersistenceOps()
    return ops.runApplyTabRenames(this[layoutCommandPersistenceContext], batches)
  }

  async moveTabToWorkspaceAcrossPartitions(
    command: CommandOf<'moveTabToWorkspace'>,
    fromHostId: string,
    toHostId: string,
    run?: { visibility?: LayoutClientVisibility }
  ): Promise<LayoutApplyOutcome> {
    const ops = await loadLayoutCommandPersistenceOps()
    return ops.runMoveTabToWorkspaceAcrossPartitions(
      this[layoutCommandPersistenceContext],
      command,
      fromHostId,
      toHostId,
      run
    )
  }

  /** Runtime-only repair: transfer pane owners before persisting one-pane-per-terminal layouts. */
  async repairDuplicatePtyPanes(
    transfer: (move: DuplicatePtyPaneTransfer) => boolean
  ): Promise<number> {
    const ops = await loadLayoutCommandPersistenceOps()
    return ops.runRepairDuplicatePtyPanes(this[layoutCommandPersistenceContext], transfer)
  }
}
