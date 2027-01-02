import { findWorkspaceWithoutOpening } from '@/lib/agent-session/launch/new-tab/background-agent-launch'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import type { CreatedWorktreeResult } from '@/store/slices/worktrees/create/worktree-create-payload'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { hasWorktreeTeardownStarted } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

// Longer than the host's own limit, so the host decides when to stop waiting.
const SETUP_WAIT_RPC_TIMEOUT_MS = 90_000

/** A chat has no startup command that can wait for Setup, so the workspace's host reports when it ends.
 *  The result no longer carries what the host started, so no window opens it again. */
export async function finishSetupBeforeChat(
  result: CreatedWorktreeResult,
  hostId: ExecutionHostId | undefined
): Promise<CreatedWorktreeResult> {
  const target = hostId
    ? (runtimeRpcTargetForAuthorityKey(hostId) ?? { kind: 'local' as const })
    : runtimeTargetForRepoOwner(useAppStore.getState(), result.worktree.repoId)
  const { setup, defaultTabs, ...withoutTerminals } = result
  try {
    if (target?.kind === 'environment') {
      // Only a host that can wait names the terminal.
      const { startupPolicy, state, terminalHandle } = result.setupReceipt ?? {}
      if (startupPolicy === 'wait-for-setup' && state === 'running' && terminalHandle) {
        await callRuntimeRpc(
          target,
          'terminal.waitForSetup',
          { terminal: terminalHandle },
          { timeoutMs: SETUP_WAIT_RPC_TIMEOUT_MS }
        )
      }
      return result
    }
    if (!setup?.waitForAgentStartup) {
      return result
    }
    const run = await window.api.worktrees.runSetupBeforeChat?.({
      worktreeId: result.worktree.id,
      worktreePath: result.worktree.path,
      setup,
      ...(defaultTabs ? { defaultTabs } : {})
    })
    return run?.started ? withoutTerminals : result
  } catch (error) {
    console.error('worktree create: waiting for setup failed', result.worktree.id, error)
    return result
  }
}

/** Ends the creation when its workspace was deleted during Setup. A refused delete keeps the chat and its prompt. */
export async function keepsWorkspaceForChat(
  creationId: string,
  worktreeId: string,
  hostId: ExecutionHostId
): Promise<boolean> {
  await waitForDeleteToSettle(creationId, worktreeId, hostId)
  if (!useAppStore.getState().pendingWorktreeCreations[creationId]) {
    return false
  }
  if ('refused' in findWorkspaceWithoutOpening(worktreeId, hostId)) {
    appStoreActions.removePendingWorktreeCreation(creationId)
    return false
  }
  return true
}

async function waitForDeleteToSettle(
  creationId: string,
  worktreeId: string,
  hostId: ExecutionHostId
): Promise<void> {
  const isSettled = (): boolean => {
    const state = useAppStore.getState()
    return (
      !state.pendingWorktreeCreations[creationId] ||
      !hasWorktreeTeardownStarted(state.deleteStateByWorktreeId, worktreeId, hostId)
    )
  }
  if (isSettled()) {
    return
  }
  await new Promise<void>((resolve) => {
    const unsubscribe = subscribeAppStoreKeys(
      ['pendingWorktreeCreations', 'deleteStateByWorktreeId'],
      () => {
        if (isSettled()) {
          unsubscribe()
          resolve()
        }
      }
    )
  })
}
