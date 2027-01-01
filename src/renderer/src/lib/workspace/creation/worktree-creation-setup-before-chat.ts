import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import type { CreatedWorktreeResult } from '@/store/slices/worktrees/create/worktree-create-payload'
import { useAppStore } from '@/store/index'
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
