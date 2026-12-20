import type { LayoutClientVisibility } from '../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'
import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type {
  CommandOf,
  LayoutApplyOutcome,
  LayoutCommand,
  LayoutEffects,
  LayoutRefusalCode
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { LayoutLiveContext } from './pane-admission/terminal-pane-admission'
import {
  resolveHostId,
  type SessionHostPartitionOperations
} from '../loading-store/workspace-sessions/session-host-partitions'
import type {
  BatchableDurableProfileStateMutation,
  DurableProfileStateMutation,
  StoreRuntimeState
} from '../loading-store/store-runtime-state'
import { revokeChatCloseFences } from '../../runtime/agent-session/agent-session-publication-fence'
import {
  applyLayout,
  applyEditorFileRenamesInPartitions,
  topologyCommitContext
} from './terminal-topology-commit'
import { keepFrozen, type LayoutCommandRun } from './command-application/layout-command-commit'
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
import {
  keepPartitionHeldLayout,
  partitionHeldLayoutOf
} from '../loading-store/workspace-sessions/held-layouts'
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
  | 'runDurableMutation'
  | 'state'
  | 'dirtyProfileStateDomains'
  | 'writesFrozen'
  | 'ptyBindingGenerations'
  | 'heldLayouts'
  | 'loadProvedReposUnmoved'
>

const layoutCommandPersistenceContext = Symbol('LayoutCommandPersistence')
type LayoutCommandPersistenceContext = {
  runtime: LayoutCommandRuntime
  sessions: SessionHostPartitionOperations
  /** Retry failed profile writes later in layout-owner builds. */
  writeLater?: () => void
  leadChatOf?: LayoutLiveContext['leadChatOf']
}

export class LayoutCommandPersistence {
  readonly [layoutCommandPersistenceContext]: LayoutCommandPersistenceContext

  constructor(
    runtime: LayoutCommandRuntime,
    sessions: SessionHostPartitionOperations,
    writeLater?: () => void,
    leadChatOf?: LayoutLiveContext['leadChatOf']
  ) {
    this[layoutCommandPersistenceContext] = { runtime, sessions, writeLater, leadChatOf }
  }

  /** Apply to every holder, routed first (local fallback); report routed effects only through onEffects. */
  applyLayoutCommand(
    command: LayoutCommand,
    hostIds: readonly string[] = [],
    run: {
      admit?: (partitions?: readonly WorkspaceSessionState[]) => boolean
      live?: LayoutLiveContext
      visibility?: LayoutClientVisibility
      stopBeforeWrite?: (ptyIds: readonly string[]) => boolean
      onEffects?: (effects: LayoutEffects) => void
      onApplied?: LayoutCommandRun['onApplied']
      /** Force save-first durability even for layout-only commands (e.g. paired-server ownership commits). */
      durable?: boolean
    } = {}
  ): Promise<LayoutApplyOutcome> {
    const context = this[layoutCommandPersistenceContext]
    const resolved = hostIds.length > 0 ? hostIds.map(resolveHostId) : [resolveHostId()]
    let effects: LayoutEffects | undefined
    const commit = raisingBindingGenerations(
      context.runtime,
      resolved,
      (hostId) => context.sessions.getWorkspaceSession(hostId),
      applyLayout(resolved, command, topologyCommitContext(context), {
        live: { leadChatOf: context.leadChatOf, ...run.live, visibility: run.visibility },
        stopBeforeWrite: run.stopBeforeWrite,
        noteEffects: (noted) => (effects = noted),
        onApplied: run.onApplied
      })
    )
    const admitted = (): BatchableDurableProfileStateMutation<LayoutApplyOutcome> => {
      if (
        run.admit &&
        !run.admit(resolved.map((hostId) => context.sessions.getWorkspaceSession(hostId)))
      ) {
        return { value: { ok: false, code: 'tab_not_found' }, persist: false }
      }
      // A pin lands here, not in a window save; a chat close pending at the journal must lose to it.
      if ('isPinned' in command && command.isPinned !== undefined) {
        revokeChatCloseFences()
      }
      return commit()
    }
    // External side effects (onApplied, stopBeforeWrite) and explicit durable requests cannot defer durability.
    const batchable = !run.onApplied && !run.stopBeforeWrite
    const writeBehind = batchable && !run.durable && isWriteBehindLayoutCommand(command)
    // Applied closes must stay closed even when persistence fails; layout-only edits commit in memory and write behind.
    const applied: Promise<LayoutApplyOutcome> = writeBehind
      ? context.runtime.runDurableMutation(writingOnly(resolved, admitted), { writeBehind: true })
      : context.writeLater && isTerminalClose(command)
        ? keptOnWriteFailure(
            (mutate) =>
              context.runtime.runDurableMutation(
                mutate,
                batchable ? { batchable: true, keepOnWriteFailure: true } : undefined
              ),
            writingOnly(resolved, admitted),
            context.writeLater
          )
        : context.runtime.runDurableMutation(
            writingOnly(resolved, admitted),
            batchable ? { batchable: true } : undefined
          )
    if (!run.onEffects) {
      return applied
    }
    return applied.then((outcome) => {
      if (outcome.ok && effects) {
        run.onEffects?.(effects)
      }
      return outcome
    })
  }

  /** Atomically rename across partitions; no panes change, so binding generations/fences stay put. */
  applyEditorFileRenamesAcrossPartitions(
    batches: readonly { hostId: string; command: CommandOf<'renameEditorFiles'> }[]
  ): Promise<LayoutApplyOutcome> {
    const context = this[layoutCommandPersistenceContext]
    const resolved = batches.map(({ hostId, command }) => ({
      hostId: resolveHostId(hostId),
      command
    }))
    return context.runtime.runDurableMutation(
      writingOnly(
        resolved.map(({ hostId }) => hostId),
        applyEditorFileRenamesInPartitions(resolved, topologyCommitContext(context))
      ),
      { batchable: true }
    )
  }

  /** Persist partition renames together and return per-tab refusals. */
  applyTabRenames(
    batches: readonly { hostId: string; renames: readonly CommandOf<'renameTab'>[] }[]
  ): Promise<{ rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[]> {
    const context = this[layoutCommandPersistenceContext]
    const resolved = batches.map(({ hostId, renames }) => ({
      hostId: resolveHostId(hostId),
      renames
    }))
    return context.runtime.runDurableMutation(
      writingOnly(
        resolved.map(({ hostId }) => hostId),
        applyLayoutRenames(resolved, topologyCommitContext(context))
      ),
      { batchable: true }
    )
  }

  /** Repo ids valid at profile load (registered, staged-migration, and paired-host repos); null: all. */
  getLoadValidRepoIds(): ReadonlySet<string> | null {
    const { state, loadProvedReposUnmoved } = this[layoutCommandPersistenceContext].runtime
    return loadValidRepoIds(state.repos, state, loadProvedReposUnmoved)
  }

  /** Persist many chat-tab opens/closes across partitions in one durable write. */
  applyChatTabBatch(
    batches: readonly { hostId: string; steps: readonly BatchedChatTabStep[] }[]
  ): Promise<ChatTabBatchOutcome> {
    if (batches.length === 0) {
      return Promise.resolve({ refused: [], written: false })
    }
    const context = this[layoutCommandPersistenceContext]
    const resolved = batches.map(({ hostId, steps }) => ({
      hostId: resolveHostId(hostId),
      steps
    }))
    const hostIds = resolved.map(({ hostId }) => hostId)
    return context.runtime.runDurableMutation(
      raisingBindingGenerations(
        context.runtime,
        hostIds,
        (hostId) => context.sessions.getWorkspaceSession(hostId),
        applyChatTabBatch(resolved, topologyCommitContext(context))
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
    const commit = topologyCommitContext(this[layoutCommandPersistenceContext])
    const [from, to] = [resolveHostId(fromHostId), resolveHostId(toHostId)]
    const { runtime } = this[layoutCommandPersistenceContext]
    return runtime.runDurableMutation(
      () => {
        const moved = moveTabAcrossPartitions(
          {
            hostId: from,
            session: commit.getSession(from),
            views: partitionHeldLayoutOf(runtime, from)
          },
          { hostId: to, session: commit.getSession(to), views: partitionHeldLayoutOf(runtime, to) },
          command,
          run?.visibility
        )
        if (!moved.sessions) {
          return { value: moved.value, persist: false }
        }
        const viewRestores = moved.views
          ? [
              keepPartitionHeldLayout(runtime, from, moved.views.from),
              keepPartitionHeldLayout(runtime, to, moved.views.to)
            ]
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
    const context = this[layoutCommandPersistenceContext]
    // Frozen/imported profiles cannot write or transfer owners.
    if (context.runtime.writesFrozen) {
      return Promise.resolve(0)
    }
    return context.runtime.runDurableMutation(
      repairDuplicatePtyPanesMutation(topologyCommitContext(context), transfer)
    )
  }
}
