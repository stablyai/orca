import { useAppStore } from '../../../store/index'
import { isFrameDrawnServerWorkspace } from '../frame-drawn/frame-drawn-server-workspace-set'
import { isWebRuntimeInitialTerminalBootstrapInFlight } from './web-runtime-initial-terminal-bootstrap'
import { dispatchWebRuntimeInitialTerminalBootstrap } from './web-runtime-initial-terminal-bootstrap-dispatch'
import {
  seedEmptyServerWorkspaceSurface,
  serverWorkspaceAwaitsFirstSurface,
  takeServerWorkspaceUserOpen,
  userOpenAwaitsServerWorkspaceSurface
} from './empty-server-workspace-default-surface'
import { shouldApplyRecoveredWebSessionTabsSnapshot } from '../tracking/tracking'
import { shouldBootstrapInitialWebRuntimeTerminal } from '../tracking/tracking-decisions'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SessionTabsStreamEvent } from '../state'
import { shouldSkipWebRuntimeWakeTerminalRespawn } from '../../hosted-terminals/restoration/web-runtime-wake-terminal-respawn'
import { isActiveSessionSubscriptionSelected } from '../subscriptions/active-session-subscription-selection'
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
    // Interim (ledger L240): seeding stays only for servers without `layout.remoteClient.v1`, until Phase 2.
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
      // Why: a user open reseeds a workspace they emptied, as the local path does.
      hasPersistedTerminalState:
        Object.hasOwn(state.tabsByWorktree, worktreeId) &&
        !(firstHostAnswer && userOpenAwaitsServerWorkspaceSurface(worktreeId)),
      firstHostAnswer
    })
  }

  const seed = async (): Promise<void> => {
    // Wake respawn and an in-flight bootstrap already own the first surface; a second open must not add another.
    if (
      disposed ||
      !serverWorkspaceAwaitsFirstSurface(worktreeId) ||
      isWebRuntimeInitialTerminalBootstrapInFlight(environmentId, worktreeId) ||
      shouldSkipWebRuntimeWakeTerminalRespawn(worktreeId)
    ) {
      return
    }
    const requested = await seedEmptyServerWorkspaceSurface(worktreeId, {
      userOpened: takeServerWorkspaceUserOpen(worktreeId),
      // Why: preferences load after this open; a switch or a torn-down subscription must not select this workspace again.
      stillEmpty: () =>
        !disposed &&
        isActiveSessionSubscriptionSelected(environmentId, worktreeId) &&
        serverWorkspaceAwaitsFirstSurface(worktreeId),
      seedShell: () => dispatchWebRuntimeInitialTerminalBootstrap(environmentId, worktreeId)
    })
    if (requested) {
      requestedInitialTerminal = true
    }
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
