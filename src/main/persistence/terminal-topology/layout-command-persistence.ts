import type { LayoutClientVisibility } from '#shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type {
  CommandOf,
  LayoutApplyOutcome,
  LayoutCommand,
  LayoutCommandResult,
  LayoutEffects,
  LayoutRefusalCode
} from '#shared/workspace-layout/workspace-layout-command-types'
import type { LayoutLiveContext } from './pane-admission/terminal-pane-admission'
import {
  resolveHostId,
  type SessionHostPartitionOperations
} from '../loading-store/workspace-sessions/session-host-partitions'
import type { SessionSnapshotOperations } from '../loading-store/workspace-sessions/session-snapshot-operations'
import { tryLiveStatusEdit } from './command-application/live-status-record-edit'
import type {
  BatchableDurableProfileStateMutation,
  DurableProfileStateMutation,
  StoreRuntimeState
} from '../loading-store/store-runtime-state'
import {
  applyLayout,
  applyEditorFileRenamesInPartitions,
  topologyCommitContext,
  type TerminalTopologyCommitContext
} from './terminal-topology-commit'
import {
  keepFrozen,
  unchangedPaneStart,
  type LayoutCommandRun
} from './command-application/layout-command-commit'
import { applyLayoutRenames } from './command-application/terminal-layout-renames-commit'
import {
  applyChatTabBatch,
  type ChatTabBatchOutcome
} from './command-application/chat-tab-batch-commit'
import type { BatchedChatTabStep } from './pane-admission/chat-tab-batch-admission'
import {
  isTerminalClose,
  keptOnWriteFailure
} from './command-application/terminal-close-write-failure'
import { isWriteBehindLayoutCommand } from './layout-command-write-behind'
import { moveTabAcrossPartitions } from './pane-moves/cross-partition-tab-move'
import { writeRestorable } from './command-application/restorable-write'
import { raisingBindingGenerations } from './pane-ownership/layout-command-binding-generations'
import type { PrimaryStateWriteOperations } from '../loading-store/profile-writing/primary-state-writes'
import { assignWorkspaceSessionPartition } from './pane-ownership/terminal-topology-membership'
import {
  repairDuplicatePtyPanesMutation,
  type DuplicatePtyPaneTransfer
} from './pane-ownership/duplicate-pty-pane-repair'
import { loadValidRepoIds } from '../restoring-sessions/valid-load-repo-ids'

/** Scope publication so readers reload only changed partitions. */
function writingOnly<T>(
  hostIds: readonly WorkspaceSessionPartitionId[],
  mutate: () => BatchableDurableProfileStateMutation<T>
): () => BatchableDurableProfileStateMutation<T>
function writingOnly<T>(
  hostIds: readonly WorkspaceSessionPartitionId[],
  mutate: () => DurableProfileStateMutation<T>
): () => DurableProfileStateMutation<T>
function writingOnly<T>(
  hostIds: readonly WorkspaceSessionPartitionId[],
  mutate: () => DurableProfileStateMutation<T>
): () => DurableProfileStateMutation<T> {
  return () => {
    const result = mutate()
    // A refusal reports no workspaces and writes nothing.
    const refused = result.persist === false && !result.writtenWorkspaces
    return { ...result, writtenHostIds: refused ? [] : hostIds }
  }
}

type LayoutCommandRuntime = Pick<
  StoreRuntimeState,
  'state' | 'admission' | 'changes' | 'ptyBindingGenerations' | 'heldLayouts' | 'load'
>

export class LayoutCommandPersistence {
  constructor(
    private readonly runtime: LayoutCommandRuntime,
    private readonly sessions: SessionHostPartitionOperations,
    private readonly sessionSnapshots: Pick<SessionSnapshotOperations, 'editSleepingAgentSession'>,
    private readonly writes: PrimaryStateWriteOperations,
    /** Retries the profile write of a terminal close that failed to save. */
    private readonly writeLater?: () => void,
    private readonly leadChatOf?: LayoutLiveContext['leadChatOf']
  ) {}

  /** Apply to every holder, routed first (local fallback); report routed effects only through onEffects. */
  applyLayoutCommand(
    command: LayoutCommand,
    hostIds: readonly string[] = [],
    run: {
      admit?: (partitions?: readonly WorkspaceSessionState[]) => boolean
      live?: LayoutLiveContext
      visibility?: LayoutClientVisibility
      stopBeforeWrite?: (ptyIds: readonly string[]) => boolean
      onEffects?: (effects: LayoutEffects, result: LayoutCommandResult) => void
      onApplied?: LayoutCommandRun['onApplied']
      onTabMoved?: LayoutCommandRun['onTabMoved']
      /** Force save-first durability even for layout-only commands (e.g. paired-server ownership commits). */
      durable?: boolean
    } = {}
  ): Promise<LayoutApplyOutcome> {
    const resolved = hostIds.length > 0 ? hostIds.map(resolveHostId) : [resolveHostId()]
    let effects: LayoutEffects | undefined
    const context = this.topology()
    const live = {
      leadChatOf: this.leadChatOf,
      equalizeGroupSplits: this.equalizeGroupSplits(),
      ...run.live,
      visibility: run.visibility
    }
    const commit = raisingBindingGenerations(
      this.runtime.ptyBindingGenerations,
      resolved,
      (hostId) => this.sessions.getWorkspaceSession(hostId),
      applyLayout(resolved, command, context, {
        live,
        stopBeforeWrite: run.stopBeforeWrite,
        noteEffects: (noted) => (effects = noted),
        onApplied: run.onApplied,
        onTabMoved: run.onTabMoved
      })
    )
    const admitted = (): BatchableDurableProfileStateMutation<LayoutApplyOutcome> => {
      if (
        run.admit &&
        !run.admit(resolved.map((hostId) => this.sessions.getWorkspaceSession(hostId)))
      ) {
        return { value: { ok: false, code: 'tab_not_found' }, persist: false }
      }
      if (!run.durable && !run.admit && !run.onApplied && !run.onEffects && !run.stopBeforeWrite) {
        const liveStatus = tryLiveStatusEdit(
          resolved,
          command,
          this.runtime.admission.isClosed,
          (hostId) => this.sessions.getWorkspaceSession(hostId),
          (paneKey, edit, hostId) =>
            this.sessionSnapshots.editSleepingAgentSession(paneKey, edit, hostId),
          run.live?.isBindingLive
        )
        if (liveStatus) {
          return liveStatus
        }
      }
      return commit()
    }
    // External side effects (onApplied, stopBeforeWrite) and explicit durable requests cannot defer durability.
    const batchable = !run.onApplied && !run.onTabMoved && !run.stopBeforeWrite
    const writeBehind = batchable && !run.durable && isWriteBehindLayoutCommand(command)
    const unchanged =
      command.type === 'startPane' &&
      !run.durable &&
      !run.admit &&
      !run.onApplied &&
      !run.onTabMoved
        ? this.writes.tryReadDuringBackgroundSnapshot(() => {
            const start = unchangedPaneStart(resolved, command, context, live)
            effects = start?.effects
            return start?.value
          })
        : undefined
    // Applied closes must stay closed even when persistence fails; layout-only edits commit in memory and write behind.
    const applied: Promise<LayoutApplyOutcome> = writeBehind
      ? this.writes.runDurableMutation(writingOnly(resolved, admitted), { writeBehind: true })
      : this.writeLater && isTerminalClose(command)
        ? keptOnWriteFailure(
            (mutate) =>
              this.writes.runDurableMutation(
                mutate,
                batchable ? { batchable: true, keepOnWriteFailure: true } : undefined
              ),
            writingOnly(resolved, admitted),
            this.writeLater
          )
        : (unchanged ??
          this.writes.runDurableMutation(
            writingOnly(resolved, admitted),
            batchable ? { batchable: true } : undefined
          ))
    if (!run.onEffects) {
      return applied
    }
    return applied.then((outcome) => {
      if (outcome.ok && effects) {
        run.onEffects?.(effects, outcome.result)
      }
      return outcome
    })
  }

  /** Atomically rename across partitions; no panes change, so binding generations/fences stay put. */
  applyEditorFileRenamesAcrossPartitions(
    batches: readonly { hostId: string; command: CommandOf<'renameEditorFiles'> }[]
  ): Promise<LayoutApplyOutcome> {
    const resolved = batches.map(({ hostId, command }) => ({
      hostId: resolveHostId(hostId),
      command
    }))
    return this.writes.runDurableMutation(
      writingOnly(
        resolved.map(({ hostId }) => hostId),
        applyEditorFileRenamesInPartitions(resolved, this.topology())
      ),
      { batchable: true }
    )
  }

  /** Persist partition renames together and return per-tab refusals. */
  applyTabRenames(
    batches: readonly { hostId: string; renames: readonly CommandOf<'renameTab'>[] }[],
    visibility?: LayoutClientVisibility
  ): Promise<{ rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[]> {
    const resolved = batches.map(({ hostId, renames }) => ({
      hostId: resolveHostId(hostId),
      renames
    }))
    return this.writes.runDurableMutation(
      writingOnly(
        resolved.map(({ hostId }) => hostId),
        applyLayoutRenames(resolved, this.topology(), visibility)
      ),
      { batchable: true }
    )
  }

  /** Repo ids valid at profile load (registered, staged-migration, and paired-host repos); null: all. */
  getLoadValidRepoIds(): ReadonlySet<string> | null {
    const { load, state } = this.runtime
    return loadValidRepoIds(state.repos, state, load.provedReposUnmoved)
  }

  /** Persist many chat-tab opens/closes across partitions in one durable write. */
  applyChatTabBatch(
    batches: readonly { hostId: string; steps: readonly BatchedChatTabStep[] }[]
  ): Promise<ChatTabBatchOutcome> {
    if (batches.length === 0) {
      return Promise.resolve({ refused: [], written: false })
    }
    const resolved = batches.map(({ hostId, steps }) => ({
      hostId: resolveHostId(hostId),
      steps
    }))
    const hostIds = resolved.map(({ hostId }) => hostId)
    return this.writes.runDurableMutation(
      raisingBindingGenerations(
        this.runtime.ptyBindingGenerations,
        hostIds,
        (hostId) => this.sessions.getWorkspaceSession(hostId),
        applyChatTabBatch(resolved, this.topology(), this.equalizeGroupSplits())
      ),
      { batchable: true }
    )
  }

  moveTabToWorkspaceAcrossPartitions(
    command: CommandOf<'moveTabToWorkspace'>,
    fromHostId: string,
    toHostId: string,
    run?: { visibility?: LayoutClientVisibility }
  ): Promise<LayoutApplyOutcome> {
    const commit = this.topology()
    const [from, to] = [resolveHostId(fromHostId), resolveHostId(toHostId)]
    const { heldLayouts } = this.runtime
    return this.writes.runDurableMutation(
      () => {
        const moved = moveTabAcrossPartitions(
          {
            hostId: from,
            session: commit.getSession(from),
            views: heldLayouts.of(from)
          },
          { hostId: to, session: commit.getSession(to), views: heldLayouts.of(to) },
          command,
          this.equalizeGroupSplits(),
          run?.visibility
        )
        if (!moved.sessions) {
          return { value: moved.value, persist: false }
        }
        const viewRestores = moved.views
          ? [heldLayouts.replace(from, moved.views.from), heldLayouts.replace(to, moved.views.to)]
          : []
        const sessionRestores = (
          [
            [from, moved.sessions.from],
            [to, moved.sessions.to]
          ] as const
        ).map(([hostId, session]) =>
          writeRestorable(
            () => commit.getSession(hostId),
            (value) =>
              commit.markDirty(assignWorkspaceSessionPartition(commit.state, hostId, value)),
            keepFrozen(hostId, session, commit)
          )
        )
        const restores = [...viewRestores, ...sessionRestores]
        return { value: moved.value, rollback: () => restores.forEach((restore) => restore()) }
      },
      { batchable: true }
    )
  }

  /** Runtime-only repair: transfer pane owners before persisting one-pane-per-terminal layouts. */
  repairDuplicatePtyPanes(transfer: (move: DuplicatePtyPaneTransfer) => boolean): Promise<number> {
    // Frozen/imported profiles cannot write or transfer owners.
    if (this.runtime.admission.writesFrozen) {
      return Promise.resolve(0)
    }
    return this.writes.runDurableMutation(
      repairDuplicatePtyPanesMutation(this.topology(), transfer)
    )
  }

  private equalizeGroupSplits(): boolean {
    return this.runtime.state.settings.terminalEqualizeSplits !== false
  }

  private topology(): TerminalTopologyCommitContext {
    return topologyCommitContext({ runtime: this.runtime, sessions: this.sessions })
  }
}
