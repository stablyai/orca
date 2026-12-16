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

/** Stamps inputs and retains config file bytes when the spec also parses config-declared efforts. */
export async function acpModelCatalogStampWithConfig(
  spec: AcpLaunchSpec,
  input: Parameters<typeof acpModelCatalogInputStamp>[1]
): Promise<{ inputStamp: string; configEffortsInput: AcpModelConfigInput }> {
  const configFiles =
    spec.modelConfigFiles && spec.modelConfigEfforts ? new Map<string, Buffer>() : undefined
  const inputStamp = await acpModelCatalogInputStamp(
    spec,
    input,
    configFiles ? (file, bytes) => configFiles.set(file, bytes) : undefined
  )
  return {
    inputStamp,
    configEffortsInput: {
      env: input.env,
      homePath: input.homePath,
      directory: input.workspace || input.homePath,
      ...(configFiles ? { configFiles } : {})
    }
  }
}

/** A listing starts the agent as a chat does: the spec's args, then the agent's Arguments setting. */
export async function acpListingArgs(
  spec: Pick<AcpLaunchSpec, 'args' | 'userLaunchArgs'>,
  resolveLaunchArgs: (() => Promise<string[]> | string[]) | undefined,
  env: Record<string, string>,
  cwd: string
): Promise<(model?: string) => string[]> {
  const userArgs =
    spec.userLaunchArgs && resolveLaunchArgs
      ? spec.userLaunchArgs(await resolveLaunchArgs(), env, cwd)
      : []
  return (model) => [...spec.args({ fullAccess: false, pluginDirs: [], model }), ...userArgs]
}

export type AcpListingDeps = { resolveLaunchArgs?: () => Promise<string[]> | string[] }

/** Stamps a listing started with the args a chat gets, and returns those args for the listing itself. */
export async function acpListingStamp(
  spec: AcpLaunchSpec,
  deps: AcpListingDeps,
  input: Parameters<typeof acpModelCatalogInputStamp>[1]
): Promise<
  Awaited<ReturnType<typeof acpModelCatalogStampWithConfig>> & {
    listingArgs: (model?: string) => string[]
  }
> {
  const listingArgs = await acpListingArgs(spec, deps.resolveLaunchArgs, input.env, input.homePath)
  const prefixArgs = [...input.prefixArgs, ...listingArgs()]
  return { ...(await acpModelCatalogStampWithConfig(spec, { ...input, prefixArgs })), listingArgs }
}
