import { isCustomAcpAgentId } from '../../../shared/agent-launch/custom-acp/custom-acp-agent'
import { resolveAcpLaunchCommand, resolveAcpLaunchCommandAsync } from './acp-launch-command'

/** A custom agent resolves as its health check does, so a chat runs the file the check found. */
export async function resolveAcpChatLaunchCommand(
  ...[spec, env, options]: Parameters<typeof resolveAcpLaunchCommand>
): Promise<ReturnType<typeof resolveAcpLaunchCommand>> {
  const { resolveCommand, ...rest } = options
  // An injected resolver names the program itself, as resolveStockProgram treats it.
  return isCustomAcpAgentId(spec.agent) && !resolveCommand
    ? resolveAcpLaunchCommandAsync(spec, env, rest)
    : resolveAcpLaunchCommand(spec, env, options)
}
