import { useEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store'
import { shouldSeedDefaultSurface } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { isTerminalWorkspaceEmptiedOnPurpose } from '../../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import { gateWorktreeAgentActivation } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { createWorkspaceTerminalHostAuthoritySelector } from '@/lib/workspace/ownership/workspace-terminal-host-authority'
import { hasStructuredAgentLaunchInWorktree } from '@/lib/agent-session/launch/structured-agent-session-launch-status'
import { isBotPage } from '../../bots/bot-workspace'
import { isEmptyWorkspaceDefaultSurfacePending } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { createInitialTerminalThroughLayoutOwner } from '@/store/terminals/tabs/creation/terminal-tab-create-through-layout-owner'
import type { TerminalColdActivationController } from './terminal-cold-activation'
import {
  getShownWorkspaceIds,
  gridCellHost,
  gridViewStore
} from '@/lib/workspace/grid-view/grid-view-core-store'

/** Still the active workspace, or a grid cell beside it: what the gates may apply to. */
function isStillShown(worktreeId: string): boolean {
  const { activeWorktreeId } = useAppStore.getState()
  return getShownWorkspaceIds(gridViewStore.getState(), activeWorktreeId).includes(worktreeId)
}

type TerminalStartupController = Pick<
  TerminalColdActivationController,
  | 'activeWorktreeId'
  | 'shownWorktreeIds'
  | 'workspaceSessionReady'
  | 'terminalStartupRestorationReady'
  | 'hydrationSucceeded'
  | 'reconcileWorktreeTabModel'
  | 'createTab'
>

export function useTerminalStartupActivation(controller: TerminalStartupController): void {
  const {
    activeWorktreeId,
    shownWorktreeIds,
    workspaceSessionReady,
    terminalStartupRestorationReady,
    hydrationSucceeded,
    reconcileWorktreeTabModel,
    createTab
  } = controller
  // The active workspace first, then the grid cells shown beside it: every one on screen gets the same gates.
  const targetsKey = [
    ...new Set([activeWorktreeId, ...shownWorktreeIds].filter((id): id is string => Boolean(id)))
  ].join('\n')
  const startupActivationGateWorktreeIdsRef = useRef(new Set<string>())
  // Subscribe so host answers rerun the passes; retain owner resolution to avoid repeating catalog walks on every store write (STA-3363).
  const hostAuthoritySelectors = useMemo(
    () =>
      (targetsKey ? targetsKey.split('\n') : []).map(
        (id) =>
          [
            id,
            // The active workspace uses its selection; a grid cell the host it was added from.
            createWorkspaceTerminalHostAuthoritySelector(
              id,
              id === activeWorktreeId ? undefined : gridCellHost(id)
            )
          ] as const
      ),
    [activeWorktreeId, targetsKey]
  )
  const hostAuthorityKey = useAppStore((state) =>
    hostAuthoritySelectors.map(([id, select]) => `${id}\u0000${select(state)}`).join('\n')
  )
  const creationPendingKey = useAppStore((state) =>
    hostAuthoritySelectors
      .filter(([id]) => findPendingWorktreeCreationId(state.pendingWorktreeCreations, id) !== null)
      .map(([id]) => id)
      .join('\n')
  )

  useEffect(() => {
    if (!workspaceSessionReady || !terminalStartupRestorationReady || !hostAuthorityKey) {
      return
    }
    const creationPending = new Set(creationPendingKey.split('\n'))
    let cancelled = false
    const state = useAppStore.getState()
    for (const [worktreeId, selectAuthority] of hostAuthoritySelectors) {
      const authority = selectAuthority(state)
      // An unanswered owner is not an empty host; seeding before its census duplicates tabs (STA-4658).
      if (
        creationPending.has(worktreeId) ||
        authority !== 'none' ||
        startupActivationGateWorktreeIdsRef.current.has(worktreeId)
      ) {
        continue
      }
      void gateWorktreeAgentActivation(worktreeId).then((outcome) => {
        if (cancelled || outcome === 'blocked' || !isStillShown(worktreeId)) {
          return
        }
        // An in-flight reseed owns the surface but remains unmarked so leaving mid-wait allows retry on return.
        if (outcome === 'empty' && isEmptyWorkspaceDefaultSurfacePending(worktreeId)) {
          return
        }
        // Only applied decisions consume the gate; canceled/blocked checks stay retryable and reruns share the in-flight promise.
        startupActivationGateWorktreeIdsRef.current.add(worktreeId)
        if (outcome !== 'empty') {
          return
        }
        // A pending or unanswered chat create, or a bot's Chat, owns the surface before its tab is published.
        if (hasStructuredAgentLaunchInWorktree(worktreeId) || isBotPage(worktreeId)) {
          return
        }
        // Why: the activation gate reconciles durable/live agent state first; only an actually empty, never-visited workspace receives a default shell.
        const { renderableTabCount } = reconcileWorktreeTabModel(worktreeId)
        // Only recorded closes preserve emptiness; reread at decision time because rows can change while waiting.
        const emptiedOnPurpose = isTerminalWorkspaceEmptiedOnPurpose(
          useAppStore.getState(),
          worktreeId
        )
        if (shouldSeedDefaultSurface(worktreeId, renderableTabCount, emptiedOnPurpose)) {
          if (
            ORCA_LAYOUT_OWNER_IS_MAIN &&
            createInitialTerminalThroughLayoutOwner(useAppStore.getState, worktreeId, () =>
              createTab(worktreeId, undefined, undefined, { pendingActivationSpawn: true })
            )
          ) {
            return
          }
          // Initial default tabs must not count as user activity and reorder the sidebar; explicit New Tab still does.
          createTab(worktreeId, undefined, undefined, { pendingActivationSpawn: true })
        }
      })
    }
    return () => {
      cancelled = true
    }
  }, [
    hostAuthorityKey,
    hostAuthoritySelectors,
    creationPendingKey,
    createTab,
    reconcileWorktreeTabModel,
    terminalStartupRestorationReady,
    workspaceSessionReady
  ])

  const startupResumeWorktreeIdsRef = useRef(new Set<string>())
  useEffect(() => {
    if (
      !workspaceSessionReady ||
      !terminalStartupRestorationReady ||
      !hydrationSucceeded ||
      !hostAuthorityKey
    ) {
      return
    }
    const state = useAppStore.getState()
    for (const [worktreeId, selectAuthority] of hostAuthoritySelectors) {
      const authority = selectAuthority(state)
      // Do not consume recovery while the host is unanswered or sleeping agents remain stranded for this session.
      if (startupResumeWorktreeIdsRef.current.has(worktreeId) || authority === 'unverifiable') {
        continue
      }
      startupResumeWorktreeIdsRef.current.add(worktreeId)
      // Startup recovery needs the same host census and in-flight gate as explicit activation.
      void gateWorktreeAgentActivation(worktreeId).then(
        (outcome) => {
          if (outcome === 'blocked') {
            startupResumeWorktreeIdsRef.current.delete(worktreeId)
          }
        },
        () => startupResumeWorktreeIdsRef.current.delete(worktreeId)
      )
    }
  }, [
    hostAuthorityKey,
    hostAuthoritySelectors,
    hydrationSucceeded,
    terminalStartupRestorationReady,
    workspaceSessionReady
  ])
}
