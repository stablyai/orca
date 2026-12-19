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
