import { resolveRetirement } from './thread-receipt-recovery'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  activateStructuredAgentSessionTab,
  findStructuredAgentSessionTab
} from '@/lib/agent-session/structured-agent-session-tab-activation'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'

// 用户主动离开一次就不再回跳。未知结果必须保留回执交给只读恢复。
export async function observeRetirement(
  retire: () => Promise<{ retired?: boolean }>,
  active: () => boolean,
  restore: () => void
) {
  let left = false
  const off = subscribeAppStoreKeys(
    [
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeView',
      'activeOrcaProfileId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    () => {
      if (!active()) {
        left = true
      }
    }
  )
  try {
    return await resolveRetirement(retire, () => !left && active(), restore)
  } finally {
    off()
  }
}

// 条件收起被明确拒绝，仅恢复仍在原工作区的同一标签。
export function restoreThreadSource(workspaceId: string, sessionId: string, tabId: string) {
  const target = { kind: 'local' } as const
  const tab = findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
    workspaceId,
    sessionId,
    target
  })
  if (tab?.id !== tabId) {
    return
  }
  const opened = activateAndRevealWorkspaceWithOutcome(workspaceId, {
    executionHostId: 'local',
    providesInitialSurface: true,
    revealInSidebar: false,
    clearSidebarFilters: false
  })
  if (!('refused' in opened)) {
    activateStructuredAgentSessionTab({ worktreeId: workspaceId, sessionId, tabId, target })
  }
}

// 等宿主确认目标激活后才允许收起来源。
export async function activateThreadTarget(workspaceId: string, targetId: string, tabId: string) {
  let activation: Promise<void> | undefined
  const opened = activateAndRevealWorkspaceWithOutcome(workspaceId, {
    executionHostId: 'local',
    providesInitialSurface: true,
    revealInSidebar: false,
    clearSidebarFilters: false
  })
  if (
    'refused' in opened ||
    !activateStructuredAgentSessionTab({
      worktreeId: workspaceId,
      sessionId: targetId,
      tabId,
      waitForOwner: (promise) => {
        activation = promise
      },
      target: { kind: 'local' }
    })
  ) {
    throw new Error('thread_activation_refused')
  }
  await activation
}
