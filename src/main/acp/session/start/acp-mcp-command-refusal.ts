import type { McpServer } from '../../generated/acp-protocol.generated'
import { withAbsoluteMcpCommands } from '../../launch/acp-mcp-server'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import { childEnvironmentView } from '../../launch/acp-structured-launch-skill-roots'
import { isAcpMcpCommandPathRefusal } from '../../transport/acp-errors'

/** Sends commands as written, since a wrapped agent (container, virtualenv) finds them itself, and
 *  opens once more with this host's paths only after the agent refused a command for not being one. */
export async function openAcpSessionWithMcpCommands<T>(
  launch: Pick<AcpStructuredLaunch, 'mcpServers' | 'env' | 'envToDelete'> & {
    spec: Pick<AcpStructuredLaunch['spec'], 'absoluteMcpCommands'>
  },
  cwd: string,
  open: (servers: McpServer[]) => Promise<T>
): Promise<T> {
  const servers = launch.mcpServers ?? []
  try {
    return await open(servers)
  } catch (error) {
    if (launch.spec.absoluteMcpCommands !== 'when-refused' || !isAcpMcpCommandPathRefusal(error)) {
      throw error
    }
    const env = childEnvironmentView(launch.env, process.env, launch.envToDelete)
    return open(await withAbsoluteMcpCommands(servers, env, cwd))
  }
}
