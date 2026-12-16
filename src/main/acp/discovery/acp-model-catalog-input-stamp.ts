import { agentModelCatalogInputStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import {
  assertStructuredAgentResolutionCurrent,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { acpProcessCwd } from '../launch/acp-launch-invocation'
import { sealSharedToolProcessChild } from '../../runtime/agent-session/environment/structured-session-child-env'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import type { AcpModelConfigInput } from './acp-model-discovery-policy'

/** Observes the program a listing runs from home and the config files its spec names, without running it. */
export async function acpModelCatalogInputStamp(
  spec: AcpLaunchSpec,
  input: {
    command: string
    prefixArgs: readonly string[]
    userArgs?: readonly string[]
    env: Record<string, string>
    homePath: string
    workspace: string
  },
  onConfigFileRead?: (file: string, bytes: Buffer) => void
): Promise<string> {
  const { command, prefixArgs, userArgs = [], env, homePath, workspace } = input
  const directories = new Set([
    homePath,
    ...(spec.modelDiscovery.kind === 'command' && workspace ? [workspace] : [])
  ])
  const configFiles = spec.modelConfigFiles?.({
    env,
    homePath,
    directory: workspace || homePath,
    ...(userArgs.length > 0 ? { userArgs } : {})
  })
  const stamps = await Promise.all(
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
  return JSON.stringify(userArgs.length > 0 ? [...stamps, userArgs] : stamps)
}

export async function acpModelCatalogProbeStamp(
  invocation: {
    spec: AcpLaunchSpec
    command: string
    prefixArgs: readonly string[]
    env: Record<string, string>
  },
  input: {
    homePath: string
    workspace: string
    resolveLaunchArgs?: () => Promise<string[]> | string[]
    operation?: StructuredAgentResolutionOperation
  }
): Promise<{
  userArgs: string[]
  identity: {
    command: string
    prefixArgs: readonly string[]
    cwd: string
    workspace: string
    userArgs?: string[]
  }
  inputStamp: string
  configEffortsInput: AcpModelConfigInput
}> {
  const { spec, command, prefixArgs, env } = invocation
  const forwardsUserArgs =
    spec.modelDiscovery.kind === 'session' && spec.modelDiscovery.forwardsUserLaunchArgs === true
  const userArgs =
    forwardsUserArgs && spec.userLaunchArgs && input.resolveLaunchArgs
      ? spec.userLaunchArgs(await input.resolveLaunchArgs(), env, input.workspace || input.homePath)
      : []
  assertStructuredAgentResolutionCurrent(input.operation)
  const { inputStamp, configEffortsInput } = await acpModelCatalogStampWithConfig(spec, {
    command,
    prefixArgs,
    userArgs,
    env,
    homePath: input.homePath,
    workspace: input.workspace
  })
  return {
    userArgs,
    identity: {
      command,
      prefixArgs,
      cwd: input.homePath,
      workspace: input.workspace,
      ...(userArgs.length > 0 ? { userArgs } : {})
    },
    inputStamp,
    configEffortsInput
  }
}

export function acpProbeSpecArgs(
  spec: AcpLaunchSpec,
  userArgs: readonly string[],
  model?: string
): string[] {
  return [...spec.args({ fullAccess: false, pluginDirs: [], model, userArgs }), ...userArgs]
}

export async function acpProbeProcessLaunch(
  invocation: {
    spec: AcpLaunchSpec
    command: string
    prefixArgs: readonly string[]
    env: Record<string, string>
    envToDelete: string[]
  },
  userArgs: readonly string[],
  cwd: string
) {
  const { spec, command, prefixArgs, env, envToDelete } = invocation
  return {
    command,
    args: [...prefixArgs, ...acpProbeSpecArgs(spec, userArgs)],
    cwd: await acpProcessCwd({ spec, cwd, env }),
    // A shared tool process started by this listing keeps its environment for later chats.
    ...(spec.sharedToolProcess
      ? sealSharedToolProcessChild(env, envToDelete)
      : { env, envToDelete })
  }
}

export function acpProbeInvocationEnvDeps<
  D extends {
    resolveEnvironment: () => Promise<Record<string, string>>
    resolveSavedEnvironment?: () => Promise<Record<string, string>>
    refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  }
>(deps: D, lookup: 'saved' | 'snapshot' | 'recover'): D {
  return lookup === 'recover'
    ? deps
    : {
        ...deps,
        resolveEnvironment: deps.resolveSavedEnvironment ?? deps.resolveEnvironment,
        refreshEnvironmentAfterMiss: undefined
      }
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
      ...(input.userArgs?.length ? { userArgs: input.userArgs } : {}),
      ...(configFiles ? { configFiles } : {})
    }
  }
}
