import { agentSessionAccountHomePath } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { workspaceMayOverrideDefaultModel } from '../../native-chat/agent-model-catalog/agent-project-model-override'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import { AcpStructuredOptions } from './acp-structured-options'

export async function acpOptionsForLaunch(
  launch: Pick<AcpStructuredLaunch, 'cwd' | 'accountHome'> & {
    spec: Pick<AcpLaunchSpec, 'agent' | 'dialect'>
  }
): Promise<AcpStructuredOptions> {
  const { agent, dialect } = launch.spec
  // A Droid project file may disappear before the catalog checks again at save time.
  const projectOverride =
    agent === 'droid' &&
    (await workspaceMayOverrideDefaultModel({
      agent,
      workspacePath: launch.cwd,
      accountHomePath: agentSessionAccountHomePath(launch.accountHome ?? null)
    }).catch(() => true))
  return new AcpStructuredOptions(dialect, projectOverride)
}
