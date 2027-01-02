import { withSignInReason } from '../../telemetry/sign-in-failure'
import { codexSpawnEnoent, isWindowsOnlyAgentCommand } from '../../codex-cli/windows-only-agent-cli'
import { HostCopyError } from '#shared/host-copy/host-copy-error'

/** codexSpawnEnoent as a sign-in failure. Lives here because workers with a bundle limit load that module. */
export function codexLoginSpawnError(command: string): Error {
  const { message, missing } = codexSpawnEnoent(command)
  return isWindowsOnlyAgentCommand(command)
    ? withSignInReason(new Error(message), 'cli_missing')
    : new HostCopyError(missing ? 'codexCliNotFound' : 'codexCliCannotRun')
}
