import { parseRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export type TerminalHandleTarget = {
  worktreeId: string
  tabId: string
  leafId: string | null
  /** The paired host a remote PTY belongs to, when the handle is not local. */
  executionHostId?: ReturnType<typeof toRuntimeExecutionHostId>
}

export function terminalHandleTarget(
  ptyId: string,
  worktreeId: string,
  tabId: string,
  leafId: string | null
): TerminalHandleTarget {
  const environmentId = parseRemoteRuntimePtyId(ptyId)?.environmentId?.trim()
  return {
    worktreeId,
    tabId,
    leafId,
    ...(environmentId ? { executionHostId: toRuntimeExecutionHostId(environmentId) } : {})
  }
}

export function ptyIdMatchesTerminalHandle(
  ptyId: string,
  handle: string,
  runtimeEnvironmentId?: string | null
): boolean {
  const targetEnvironmentId = runtimeEnvironmentId?.trim() || null
  if (ptyId === handle) {
    return targetEnvironmentId === null
  }
  const remotePty = parseRemoteRuntimePtyId(ptyId)
  if (!remotePty || remotePty.handle !== handle) {
    return false
  }
  const ptyEnvironmentId = remotePty.environmentId?.trim() || null
  if (runtimeEnvironmentId === undefined) {
    return true
  }
  return ptyEnvironmentId === targetEnvironmentId
}
