import { getConnectionExecutionHostId } from '#shared/execution-host/execution-host'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '#shared/worktree/host-qualified-identity'

/** Carry the proven Git execution host; worktree ID alone cannot distinguish host twins. */
export function ipcGitWorktreeTarget(args: {
  worktreeId?: string
  connectionId?: string
}): HostWorktreeTarget | undefined {
  return args.worktreeId
    ? hostWorktreeTarget({
        id: args.worktreeId,
        hostId: getConnectionExecutionHostId(args.connectionId)
      })
    : undefined
}
