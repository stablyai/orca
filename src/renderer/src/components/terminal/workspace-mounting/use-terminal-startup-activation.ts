import { useEffect, useMemo, useReducer, useRef } from 'react'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { shouldSeedDefaultSurface } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { isTerminalWorkspaceEmptiedOnPurpose } from '#shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import { gateWorktreeAgentActivation } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { createWorkspaceTerminalHostAuthoritySelector } from '@/lib/workspace/ownership/workspace-terminal-host-authority'
import { hasStructuredAgentLaunchInWorktree } from '@/lib/agent-session/launch/structured-agent-session-launch-status'
import { isBotPage } from '@/lib/bots/workspaces/bot-workspace'
import { isEmptyWorkspaceDefaultSurfacePending } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import { whenOrcaIsHere } from '@/runtime/orca-away/orca-away-status'
import { createInitialTerminalThroughLayoutOwner } from '@/store/terminals/tabs/creation/terminal-tab-create-through-layout-owner'
import type { TerminalColdActivationController } from './terminal-cold-activation'

type TerminalStartupController = Pick<
  TerminalColdActivationController,
  | 'activeWorktreeId'
  | 'workspaceSessionReady'
  | 'terminalStartupRestorationReady'
  | 'hydrationSucceeded'
  | 'reconcileWorktreeTabModel'
  | 'createTab'
>

export function useTerminalStartupActivation(controller: TerminalStartupController): void {
  const {
    activeWorktreeId,
    workspaceSessionReady,
    terminalStartupRestorationReady,
    hydrationSucceeded,
    reconcileWorktreeTabModel,
    createTab
  } = controller
  const startupActivationKeysRef = useRef(new Set<string>())
  const [retryGeneration, retryStartup] = useReducer((count: number) => count + 1, 0)
  // Subscribe so host answers rerun the passes; retain owner resolution to avoid repeating catalog walks on every store write (STA-3363).
  const hostAuthoritySelector = useMemo(
    () => createWorkspaceTerminalHostAuthoritySelector(activeWorktreeId),
    [activeWorktreeId]
  )
  const activeWorktreeHostAuthority = useAppStore(hostAuthoritySelector)
  const activeHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const activeWorktreeCreationPending = useAppStoreKey(
    'pendingWorktreeCreations',
    (pendingWorktreeCreations) =>
      findPendingWorktreeCreationId(
        pendingWorktreeCreations,
        activeWorktreeId,
        activeHostId ?? undefined
      ) !== null
  )

  useEffect(() => {
    if (
      !workspaceSessionReady ||
      !terminalStartupRestorationReady ||
      !activeWorktreeId ||
      activeWorktreeCreationPending
    ) {
      return
    }
    // An unanswered owner is not an empty host; seeding before its census duplicates tabs (STA-4658).
    if (activeWorktreeHostAuthority !== 'none') {
      return
    }
    const key = activeHostId
      ? workspaceIdentityOf(activeHostId, activeWorktreeId)
      : activeWorktreeId
    if (startupActivationKeysRef.current.has(key)) {
      return
    }
    let cancelled = false
    // Asked in an outage it stays blocked, and nothing asks again.
    const cancelWait = whenOrcaIsHere(async () => {
      const outcome = await gateWorktreeAgentActivation(activeWorktreeId)
      const state = useAppStore.getState()
      if (
        cancelled ||
        outcome === 'blocked' ||
        state.activeWorktreeId !== activeWorktreeId ||
        state.activeWorkspaceExecutionHostId !== activeHostId
      ) {
        return
      }
      // An in-flight reseed owns the surface but remains unmarked so leaving mid-wait allows retry on return.
      if (outcome === 'empty' && isEmptyWorkspaceDefaultSurfacePending(activeWorktreeId)) {
        return
      }
      // Only applied decisions consume the gate; canceled/blocked checks stay retryable and reruns share the in-flight promise.
      startupActivationKeysRef.current.add(key)
      if (outcome !== 'empty') {
        return
      }
      // A pending or unanswered chat create, or a bot's Chat, owns the surface before its tab is published.
      if (hasStructuredAgentLaunchInWorktree(activeWorktreeId) || isBotPage(activeWorktreeId)) {
        return
      }
      // Why: the activation gate reconciles durable/live agent state first; only an actually empty, never-visited workspace receives a default shell.
      const { renderableTabCount } = reconcileWorktreeTabModel(activeWorktreeId)
      // Only recorded closes preserve emptiness; reread at decision time because rows can change while waiting.
      const emptiedOnPurpose = isTerminalWorkspaceEmptiedOnPurpose(
        useAppStore.getState(),
        activeWorktreeId
      )
      if (shouldSeedDefaultSurface(activeWorktreeId, renderableTabCount, emptiedOnPurpose)) {
        // Initial tabs must not count as user activity and reorder the sidebar.
        const createInitialTab = () =>
          createTab(activeWorktreeId, undefined, undefined, { pendingActivationSpawn: true })
        const requested = createInitialTerminalThroughLayoutOwner(
          useAppStore.getState,
          activeWorktreeId,
          createInitialTab,
          () => {
            startupActivationKeysRef.current.delete(key)
            // A return before the refusal skipped this key. Never loop on a refusal in the same activation.
            const current = useAppStore.getState()
            if (
              cancelled &&
              current.activeWorktreeId === activeWorktreeId &&
              current.activeWorkspaceExecutionHostId === activeHostId
            ) {
              retryStartup()
            }
          }
        )
        if (!requested) {
          createInitialTab()
        }
      }
    })
    return () => {
      cancelled = true
      cancelWait()
    }
  }, [
    activeWorktreeId,
    activeWorktreeHostAuthority,
    activeWorktreeCreationPending,
    activeHostId,
    retryGeneration,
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
      !activeWorktreeId
    ) {
      return
    }
    if (startupResumeWorktreeIdsRef.current.has(activeWorktreeId)) {
      return
    }
    // Do not consume recovery while the host is unanswered or sleeping agents remain stranded for this session.
    if (activeWorktreeHostAuthority === 'unverifiable') {
      return
    }
    startupResumeWorktreeIdsRef.current.add(activeWorktreeId)
    // Startup recovery needs the same host census and in-flight gate as explicit activation.
    void gateWorktreeAgentActivation(activeWorktreeId).then(
      (outcome) => {
        if (outcome === 'blocked') {
          startupResumeWorktreeIdsRef.current.delete(activeWorktreeId)
        }
      },
      () => startupResumeWorktreeIdsRef.current.delete(activeWorktreeId)
    )
  }, [
    activeWorktreeId,
    activeWorktreeHostAuthority,
    hydrationSucceeded,
    terminalStartupRestorationReady,
    workspaceSessionReady
  ])
}
