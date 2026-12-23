import { noteRequestWrite } from '../../../persistence/request-write-scope'
import { savedSessionId } from '../../agent-session/lifecycle/saved-structured-agent-session-restoration'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { TabSplit } from '../../../../shared/workspace-layout/tab-groups/tab-split-placement'
import { placeHeldEmptyGroups } from '../../../../shared/workspace-layout/tab-groups/held-empty-groups'
import type { PartitionHeldLayout } from '../../../persistence/loading-store/workspace-sessions/held-layouts'
import type { SavedPartitionCacheOwner } from '../../terminal/surface/saved-partition-layout-cache'
import {
  chatTabLayoutCommand,
  loadChatTabLayout,
  resolveVisibleActiveGroupId,
  type ChatTabChange,
  type ChatTabLayoutCommand,
  type OwnerPlacementVisibilityFor
} from './agent-session-tab-layout'

const MAX_STALE_PLACEMENT_RETRIES = 3

export type QueuedChatTabChange = {
  worktreeId: string
  change: ChatTabChange
  eligible?: () => boolean
}

export type ChatTabApplyRun = {
  admit: (partitions?: readonly WorkspaceSessionState[]) => boolean
  /** Where an opened chat goes, instead of the command's group. */
  split?: TabSplit
}

/** Serialize changes against the current layout so close follows open; log refusals and continue. */
export function createChatTabLayoutQueue(deps: {
  sessionOf: (worktreeId: string) => WorkspaceSessionState | null
  /** Called only with a saved session; unplaceable worktrees throw. */
  hostIdOf: (worktreeId: string) => WorkspaceSessionPartitionId
  /** Owning store for incremental saved-partition caching; released with the store. */
  cacheOwner?: () => SavedPartitionCacheOwner | null
  heldLayoutsOf?: (hostId: WorkspaceSessionPartitionId) => PartitionHeldLayout | undefined
  ownerPlacementVisibilityFor?: OwnerPlacementVisibilityFor
  apply: (command: ChatTabLayoutCommand, run?: ChatTabApplyRun) => Promise<LayoutApplyReply>
  /** Optional batched commit for multi-change restoration; returning false falls back to `apply`. */
  applyBatch?: (changes: readonly QueuedChatTabChange[]) => Promise<boolean>
}) {
  let queue: Promise<void> = Promise.resolve()
  const pending = new Set<QueuedChatTabChange>()
  const commandNow = ({ worktreeId, change }: QueuedChatTabChange) => {
    const session = deps.sessionOf(worktreeId)
    if (!session) {
      return chatTabLayoutCommand(undefined, undefined, worktreeId, change)
    }
    const hostId = deps.hostIdOf(worktreeId)
    const { loaded, activeGroupId } = loadChatTabLayout(
      hostId,
      session,
      worktreeId,
      deps.cacheOwner?.()
    )
    const saved = loaded.layout.workspaces[worktreeId]
    // Saves drop empty split groups, so a chat launched from one would open in the active group instead.
    const workspace =
      saved && 'open' in change && change.open.placement?.groupId
        ? placeHeldEmptyGroups(saved, deps.heldLayoutsOf?.(hostId)?.[worktreeId]?.emptyGroups)
            .workspace
        : saved
    return chatTabLayoutCommand(
      workspace,
      resolveVisibleActiveGroupId(
        activeGroupId,
        worktreeId,
        change,
        deps.ownerPlacementVisibilityFor
      ),
      worktreeId,
      change
    )
  }
  const enqueue = (
    input: readonly QueuedChatTabChange[] | (() => readonly QueuedChatTabChange[])
  ) => {
    if (typeof input !== 'function') {
      for (const change of input) {
        if ('open' in change.change) {
          pending.add(change)
        }
      }
    }
    queue = queue.then(async () => {
      let changes: readonly QueuedChatTabChange[]
      try {
        changes = typeof input === 'function' ? input() : input
      } catch (error) {
        console.warn('[agent-session-tabs] reading chat tab changes failed:', error)
        return
      }
      let runChanges = changes
      if (deps.applyBatch && changes.length > 1) {
        const actionable: QueuedChatTabChange[] = []
        const mutatedWorktrees = new Set<string>()
        for (const queued of changes) {
          try {
            if (queued.eligible && !queued.eligible()) {
              pending.delete(queued)
              continue
            }
            if (commandNow(queued) !== null) {
              actionable.push(queued)
              mutatedWorktrees.add(queued.worktreeId)
            } else if (mutatedWorktrees.has(queued.worktreeId)) {
              actionable.push(queued)
            } else {
              pending.delete(queued)
            }
          } catch (error) {
            pending.delete(queued)
            console.warn('[agent-session-tabs] a chat tab change failed:', error)
          }
        }
        if (actionable.length === 0) {
          return
        }
        if (actionable.length > 1) {
          let handled = false
          try {
            handled = await deps.applyBatch(actionable)
          } catch (error) {
            console.warn('[agent-session-tabs] a chat tab batch failed:', error)
          }
          if (handled) {
            for (const queued of actionable) {
              pending.delete(queued)
            }
            return
          }
        }
        runChanges = actionable
      }
      for (const queued of runChanges) {
        try {
          let placementRetries = 0
          for (let step = 0; step < 2;) {
            if (queued.eligible && !queued.eligible()) {
              break
            }
            const command = commandNow(queued)
            let placementChanged = false
            const reply = command
              ? await deps.apply(command, {
                  split: 'open' in queued.change ? queued.change.open.placement?.split : undefined,
                  admit: (partitions) => {
                    if (queued.eligible && !queued.eligible()) {
                      return false
                    }
                    const current = commandNow(queued)
                    if (JSON.stringify(current) !== JSON.stringify(command)) {
                      placementChanged =
                        command.type === 'openAgentSessionTab' &&
                        current?.type === command.type &&
                        current.workspace === command.workspace &&
                        current.tabId === command.tabId &&
                        current.sessionId === command.sessionId &&
                        current.agent === command.agent
                      return false
                    }
                    return (
                      command.type !== 'closeTabs' ||
                      !partitions ||
                      partitions.every((partition) => {
                        const tab = partition.unifiedTabs?.[queued.worktreeId]?.find(
                          (candidate) => candidate.id === command.tabIds[0]
                        )
                        const sessionId =
                          'open' in queued.change
                            ? queued.change.open.sessionId
                            : queued.change.close
                        return !!tab && savedSessionId(tab) === sessionId
                      })
                    )
                  }
                })
              : null
            if (
              placementChanged &&
              reply &&
              !reply.ok &&
              reply.code === 'tab_not_found' &&
              placementRetries < MAX_STALE_PLACEMENT_RETRIES
            ) {
              placementRetries++
              continue
            }
            if (command && reply && !reply.ok) {
              console.warn(`[agent-session-tabs] ${command.type} refused:`, reply.code)
            }
            if (!reply?.ok || !('open' in queued.change) || command?.type !== 'closeTabs') {
              break
            }
            step++
          }
        } catch (error) {
          console.warn('[agent-session-tabs] a chat tab change failed:', error)
        } finally {
          pending.delete(queued)
        }
      }
    })
    // A request that queued these changes answers after they reach main's layout.
    noteRequestWrite(queue)
    return queue
  }
  return Object.assign(enqueue, { pendingOpens: () => [...pending] })
}
