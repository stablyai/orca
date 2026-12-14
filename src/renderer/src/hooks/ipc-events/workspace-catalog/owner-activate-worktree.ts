import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  WorktreeDefaultTabsLaunch,
  WorktreeSetupLaunch,
  WorktreeStartupLaunch
} from '../../../../../shared/worktree/creation/launch-types'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { selectRevealedTabInWorktree } from '@/runtime/window-ownership/window-ownership-tab-reveal'
import { useAppStore } from '@/store'
import { replyWorkspaceActivation } from './workspace-activation-reply'
import type { WorktreeEventRuntime } from './worktree-event-runtime'

export type OwnerActivateWorktreePayload = {
  requestId?: string
  repoId?: string
  worktreeId: string
  executionHostId?: ExecutionHostId
  tabId?: string
  setup?: WorktreeSetupLaunch
  startup?: WorktreeStartupLaunch
  defaultTabs?: WorktreeDefaultTabsLaunch
  providesInitialSurface?: boolean
}

export function applyOwnerActivateWorktree(
  {
    requestId,
    repoId,
    worktreeId,
    executionHostId,
    tabId,
    setup,
    startup,
    defaultTabs,
    providesInitialSurface
  }: OwnerActivateWorktreePayload,
  worktreeRuntime: Pick<WorktreeEventRuntime, 'activateNotifiedWorktree'>
): void {
  if (tabId && useAppStore.getState().activeWorktreeId === worktreeId) {
    useAppStore.getState().setActiveView('terminal')
    if (selectRevealedTabInWorktree(worktreeId, tabId)) {
      replyWorkspaceActivation(requestId, { opened: { primaryTabId: null } })
      return
    }
  }
  if (parseWorkspaceKey(worktreeId)?.type === 'folder' || !repoId) {
    const outcome = activateAndRevealWorkspaceWithOutcome(worktreeId, {
      ...(executionHostId ? { executionHostId } : {}),
      ...(providesInitialSurface ? { providesInitialSurface } : {}),
      fromOwnerRouting: true
    })
    if (tabId && 'opened' in outcome) {
      selectRevealedTabInWorktree(worktreeId, tabId)
    }
    replyWorkspaceActivation(requestId, outcome)
    return
  }
  const allowRuntimeEnvironment = Boolean(executionHostId?.startsWith('runtime:'))
  void worktreeRuntime
    .activateNotifiedWorktree(
      {
        type: 'activateWorktree',
        repoId,
        worktreeId,
        ...(setup ? { setup } : {}),
        ...(startup ? { startup } : {}),
        ...(defaultTabs ? { defaultTabs } : {}),
        ...(providesInitialSurface ? { providesInitialSurface } : {})
      },
      {
        allowRuntimeEnvironment,
        ...(executionHostId ? { executionHostId } : {}),
        fromOwnerRouting: true
      }
    )
    .then((outcome) => {
      if (tabId && outcome && 'opened' in outcome) {
        selectRevealedTabInWorktree(worktreeId, tabId)
      }
      replyWorkspaceActivation(requestId, outcome)
    })
    .catch((error) => {
      console.error('Failed to activate CLI-created worktree:', error)
      replyWorkspaceActivation(requestId, null)
    })
}
