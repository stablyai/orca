// Orca Cloud: a fresh agent launch gets the account's stored API keys; a reattach or command-less
// shell gets none, and credentials carried in from the sandbox's own environment are dropped.
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  withHostAgentApiKeyLaunchEnv,
  withoutCarriedAgentCredentials
} from '../../../hosted-sandbox/cloud-desktop-keys'

export async function withStoredKeyEnv(
  env: Record<string, string> | undefined,
  launch: { preAdoptedStablePane: boolean; launchCommand: string | undefined },
  launchAgent: TuiAgent | undefined,
  connectionId: string | null | undefined
): Promise<Record<string, string>> {
  return {
    ...withoutCarriedAgentCredentials(
      launch.preAdoptedStablePane || launch.launchCommand === undefined
        ? env
        : await withHostAgentApiKeyLaunchEnv(env, launchAgent, connectionId)
    )
  }
}
