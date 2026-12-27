import { agentModelCatalogInputStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpListingNeedsChatFolder, type AcpModelConfigInput } from './acp-model-discovery-policy'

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
  // Only folder-scoped catalogs include workspace inputs in their stamp, matching their fingerprint.
  const stampWorkspace = acpListingNeedsChatFolder(spec.modelDiscovery) ? workspace : ''
  const directories = new Set([
    homePath,
    ...(spec.modelDiscovery.kind === 'command' && stampWorkspace ? [stampWorkspace] : [])
  ])
  const configFiles = spec.modelConfigFiles?.({
    env,
    homePath,
    directory: stampWorkspace || homePath
  })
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

/** Stamps inputs and retains config file bytes only for listings that consume them. */
export async function acpModelCatalogStampWithConfig(
  spec: AcpLaunchSpec,
  input: Parameters<typeof acpModelCatalogInputStamp>[1]
): Promise<{ inputStamp: string; configInput: AcpModelConfigInput }> {
  const readsConfig =
    spec.modelConfigEfforts ||
    (spec.modelDiscovery.kind === 'command' && spec.modelDiscovery.usesConfigFiles)
  const configFiles = spec.modelConfigFiles && readsConfig ? new Map<string, Buffer>() : undefined
  const inputStamp = await acpModelCatalogInputStamp(
    spec,
    input,
    configFiles ? (file, bytes) => configFiles.set(file, bytes) : undefined
  )
  return {
    inputStamp,
    configInput: {
      env: input.env,
      homePath: input.homePath,
      directory: input.workspace || input.homePath,
      ...(configFiles ? { configFiles } : {})
    }
  }
}
