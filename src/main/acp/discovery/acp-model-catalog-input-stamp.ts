import { agentModelCatalogInputStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpModelConfigInput } from './acp-model-discovery-policy'

/** Observes the program a listing runs from home and the config files its spec names, without running it. */
export async function acpModelCatalogInputStamp(
  spec: AcpLaunchSpec,
  input: {
    command: string
    prefixArgs: readonly string[]
    env: Record<string, string>
    homePath: string
    workspace: string
  },
  onConfigFileRead?: (file: string, bytes: Buffer) => void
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
          ...(directory === homePath &&
            configFiles && {
              configFiles,
              ...(onConfigFileRead ? { onConfigFileRead } : {})
            })
        })
      )
    )
  )
}

/** Stamps inputs and retains config file bytes for configured models and efforts. */
export async function acpModelCatalogStampWithConfig(
  spec: AcpLaunchSpec,
  input: Parameters<typeof acpModelCatalogInputStamp>[1]
): Promise<{ inputStamp: string; modelConfigInput: AcpModelConfigInput }> {
  const discovery = spec.modelDiscovery
  const configFiles =
    spec.modelConfigFiles &&
    (spec.modelConfigEfforts || (discovery.kind === 'command' && discovery.readConfiguredModel))
      ? new Map<string, Buffer>()
      : undefined
  const inputStamp = await acpModelCatalogInputStamp(
    spec,
    input,
    configFiles ? (file, bytes) => configFiles.set(file, bytes) : undefined
  )
  return {
    inputStamp,
    modelConfigInput: {
      env: input.env,
      homePath: input.homePath,
      directory: input.workspace || input.homePath,
      ...(configFiles ? { configFiles } : {})
    }
  }
}
