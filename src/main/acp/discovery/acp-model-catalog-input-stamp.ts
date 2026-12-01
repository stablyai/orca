import { agentModelCatalogInputStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'

/** Observes the program a listing runs from home and the config files its spec names, without running it. */
export async function acpModelCatalogInputStamp(
  spec: AcpLaunchSpec,
  input: {
    command: string
    prefixArgs: readonly string[]
    env: Record<string, string>
    homePath: string
    workspace: string
  }
): Promise<string> {
  const { command, prefixArgs, env, homePath, workspace } = input
  const directories = new Set([
    homePath,
    ...(spec.modelDiscovery.kind === 'command' && workspace ? [workspace] : [])
  ])
  const configFiles = spec.modelConfigFiles?.({ env, homePath, directory: workspace || homePath })
  return JSON.stringify(
    await Promise.all(
      [...directories].map((directory) =>
        agentModelCatalogInputStamp({
          command,
          prefixArgs,
          cwd: directory,
          env,
          // Every directory reads the same config files; stamp them once.
          ...(directory === homePath && configFiles && { configFiles })
        })
      )
    )
  )
}
