import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { resolveWorktreeExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'

/** The OS of the machine that spawns the workspace's terminals: Windows for a WSL workspace. */
export function quickCommandHostPlatform(worktreeId: string): NodeJS.Platform | undefined {
  const fact = resolveWorktreeExecutionHostPlatform(
    useAppStore.getState(),
    readRuntimeStatuses(),
    worktreeId,
    null
  )
  if (fact.kind !== 'known') {
    return undefined
  }
  return fact.hostKind === 'local' ? CLIENT_PLATFORM : fact.platform
}
