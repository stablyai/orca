import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '../../../store/index'
import { isFrameDrawnServerWorkspace } from '../frame-drawn/frame-drawn-server-workspace-set'
import { seedOnlyIfAgentLaunchFails } from './agent-launch-owns-first-terminal'
import { isWebRuntimeInitialTerminalBootstrapInFlight } from './web-runtime-initial-terminal-bootstrap'
import { dispatchWebRuntimeInitialTerminalBootstrap } from './web-runtime-initial-terminal-bootstrap-dispatch'
import { isActiveSessionSubscriptionSelected } from '../subscriptions/active-session-subscription-selection'
import { shouldApplyRecoveredWebSessionTabsSnapshot } from '../tracking/tracking'
import { shouldBootstrapInitialWebRuntimeTerminal } from '../tracking/tracking-decisions'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SessionTabsStreamEvent } from '../state'
import { hasSplitLandingGroup } from '../../../store/slices/tabs/split-landing-groups'
import { hasRecordIndependentRenderableTab } from '../../../store/slices/tabs/tabs-reconciliation'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { hasStructuredAgentLaunchInWorktree } from '@/lib/agent-session/launch/structured-agent-session-launch-status'
import { isEmptyWorkspaceDefaultSurfacePending } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import { awaitsWorktreeDeleteRetry } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import { isTeammateViewOwner } from '../../../../../shared/workspace/identity/teammate-view-owner-name'

type SessionTabsFrame = RuntimeMobileSessionTabsResult & { type: 'snapshot' | 'updated' }

type DeferredSeed = {
  event: SessionTabsFrame
  firstHostAnswer: boolean
  receivedFrame: number
  runtimeId: string | undefined
}

export type InitialTerminalSeeder = {
  /** Whether an applied, fresh frame asks for the worktree's first terminal. */
  decide: (event: SessionTabsStreamEvent, firstHostAnswer: boolean) => boolean
  /** Records the latest applied frame's verdict; only an unselected worktree keeps it pending. */
  noteAppliedFrame: (seed: DeferredSeed | null, selected: boolean) => void
  seed: () => Promise<void>
  /** The worktree was selected again on a warm stream that never re-sends its answer. */
  reconsiderSelected: (selected: boolean) => void
  dispose: () => void
}

export function createInitialTerminalSeeder(
  environmentId: string,
  worktreeId: string
): InitialTerminalSeeder {
  let requestedInitialTerminal = false
  let deferred: DeferredSeed | null = null
  let disposed = false

  const decide = (event: SessionTabsStreamEvent, firstHostAnswer: boolean): boolean => {
    // A frame-drawn workspace's tabs are not the mirror's to create.
    // Interim: seeding stays only for servers without `layout.remoteClient.v1`.
    if (isFrameDrawnServerWorkspace(environmentId, worktreeId)) {
      return false
    }
    // Looking at a teammate's workspace is never its first open.
    if (isTeammateViewOwner(environmentId)) {
      return false
    }
    const state = useAppStore.getState()
    return shouldBootstrapInitialWebRuntimeTerminal({
      event,
      activeWorktreeId: worktreeId,
      // Closure guard prevents reseeding after its successful create; failed creates leave it retryable. Shared latch survives effect reinstall so fresh closures cannot duplicate pending creates (STA-6173).
      requestedInitialTerminal:
        requestedInitialTerminal ||
        isWebRuntimeInitialTerminalBootstrapInFlight(environmentId, worktreeId),
      snapshotIsFresh: true,
      localTerminalCount: (state.tabsByWorktree[worktreeId] ?? []).length,
      hasPersistedTerminalState: Object.hasOwn(state.tabsByWorktree, worktreeId),
      firstHostAnswer
    })
  }

  const seed = async (): Promise<void> => {
    const state = useAppStore.getState()
    if (
      state.tabsByWorktree[worktreeId]?.length ||
      isEmptyWorkspaceDefaultSurfacePending(worktreeId) ||
      hasSplitLandingGroup(state, worktreeId) ||
      hasRecordIndependentRenderableTab(state, worktreeId) ||
      findPendingWorktreeCreationId(state.pendingWorktreeCreations, worktreeId, (hostId) => {
        // An SSH checkout can be served by this runtime even when its host ID names the SSH target.
        const owner = runtimeEnvironmentIdForWorkspaceOwner(state, {
          workspaceId: worktreeId,
          hostId
        })
        return owner.kind === 'ambiguous' || owner.environmentId === environmentId
      }) !== null ||
      hasStructuredAgentLaunchInWorktree(worktreeId) ||
      awaitsWorktreeDeleteRetry(worktreeId)
    ) {
      return
    }
    // A local surface can precede its publication in the host's empty snapshot.
    if (state.reconcileWorktreeTabModel(worktreeId).renderableTabCount !== 0) {
      return
    }
    if (seedOnlyIfAgentLaunchFails(environmentId, worktreeId, seedAfterFailedLaunch)) {
      return
    }
    if (await dispatchWebRuntimeInitialTerminalBootstrap(environmentId, worktreeId)) {
      requestedInitialTerminal = true
    }
  }

  const seedAfterFailedLaunch = (): void => {
    if (disposed || !isActiveSessionSubscriptionSelected(environmentId, worktreeId)) {
      return
    }
    void seed().catch((error) => {
      console.warn('[web-session-tabs-sync] terminal after failed agent launch failed:', error)
    })
  }

  return {
    decide,
    noteAppliedFrame: (next, selected) => {
      deferred = next && !selected ? next : null
    },
    seed,
    reconsiderSelected: (selected) => {
      const pending = deferred
      if (disposed || !pending || !selected) {
        return
      }
      deferred = null
      // Why: newer evidence (often via the all-worktrees stream) supersedes the held empty answer.
      if (
        !shouldApplyRecoveredWebSessionTabsSnapshot(
          environmentId,
          pending.event,
          pending.receivedFrame,
          pending.runtimeId
        )
      ) {
        return
      }
      // Why re-decide: local tabs or another closure's create may have filled the worktree since.
      if (!decide(pending.event, pending.firstHostAnswer)) {
        return
      }
      void seed().catch((error) => {
        console.warn('[web-session-tabs-sync] deferred initial terminal failed:', error)
      })
    },
    dispose: () => {
      disposed = true
      deferred = null
    }
  }
}
