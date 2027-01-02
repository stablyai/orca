import { resolve } from 'node:path'
import { agentModelCatalogInputStamp } from '../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import {
  acpListingNeedsChatFolder,
  acpListingRunsInWorkspace,
  type AcpModelConfigInput
} from './acp-model-discovery-policy'

/** Observes the program a listing runs and the config files its spec names, without running it. */
async function acpModelCatalogInputStamp(
  spec: AcpLaunchSpec,
  input: {
    command: string
    prefixArgs: readonly string[]
    env: Record<string, string>
    homePath: string
    workspace: string
  },
  configFiles: readonly string[] | undefined,
  onConfigFileRead?: (file: string, bytes: Buffer) => void,
  onAlternateStamp?: (stamp: string) => void
): Promise<string> {
  const { command, prefixArgs, env, homePath, workspace } = input
  const commandListing = spec.modelDiscovery.kind === 'command'
  const baseDirectory = acpListingRunsInWorkspace(spec, workspace) ? workspace : homePath
  const compareDefaults = commandListing && !acpListingNeedsChatFolder(spec.modelDiscovery)
  const fromWorkspace = commandListing && workspace && workspace !== homePath
  const sameCommand =
    compareDefaults &&
    prefixArgs.length === 0 &&
    resolve(homePath, command) === resolve(workspace || homePath, command)
  const directories = fromWorkspace && !sameCommand ? [homePath, workspace] : [baseDirectory]
  let commandStamp: string | undefined
  const rememberCommand = (stamp: string) => {
    commandStamp = stamp
  }
  const serialize = (stamps: string[]) => {
    if (commandStamp && fromWorkspace && sameCommand) {
      stamps.push(commandStamp)
    }
    // A workspace listing can differ from prewarm even when both measure the same default.
    if (commandStamp && (!fromWorkspace || stamps[1] === commandStamp)) {
      onAlternateStamp?.(JSON.stringify(fromWorkspace ? [stamps[0]] : [stamps[0], commandStamp]))
    }
    return JSON.stringify(stamps)
  }
  return serialize(
    await Promise.all(
      directories.map((directory) =>
        agentModelCatalogInputStamp({
          command,
          prefixArgs,
          cwd: directory,
          env,
          onCommandStamp: compareDefaults && directory === homePath ? rememberCommand : undefined,
          // Every directory reads the same config files; stamp them once.
          ...(directory === baseDirectory &&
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
): Promise<{
  inputStamp: string
  alternateInputStamp?: string
  stampFolder?: string
  joinsFolderListing?: true
  configInput: AcpModelConfigInput
}> {
  const { env, homePath, workspace } = input
  const directory = workspace || homePath
  const configPaths = await spec.modelConfigFiles?.({ env, homePath, directory })
  const readsConfig =
    spec.modelConfigEfforts ||
    (spec.modelDiscovery.kind === 'command' && spec.modelDiscovery.usesConfigFiles)
  const configFiles = spec.modelConfigFiles && readsConfig ? new Map<string, Buffer>() : undefined
  let alternateInputStamp: string | undefined
  const inputStamp = await acpModelCatalogInputStamp(
    spec,
    input,
    configPaths,
    configFiles ? (file, bytes) => configFiles.set(file, bytes) : undefined,
    (stamp) => {
      alternateInputStamp = stamp
    }
  )
  const customWorkspaceListing = acpListingRunsInWorkspace(spec, workspace)
  // No alternate means the command resolves differently in this folder.
  const followsFolder =
    workspace !== '' &&
    (customWorkspaceListing ||
      (spec.modelDiscovery.kind === 'command' && !alternateInputStamp) ||
      (workspace !== homePath &&
        configPaths !== undefined &&
        JSON.stringify(configPaths) !==
          JSON.stringify(await spec.modelConfigFiles?.({ env, homePath, directory: homePath }))))
  return {
    inputStamp,
    alternateInputStamp,
    ...(followsFolder ? { stampFolder: workspace } : {}),
    ...(!customWorkspaceListing && (workspace === '' || workspace === homePath)
      ? { joinsFolderListing: true }
      : {}),
    configInput: {
      env,
      homePath,
      directory,
      ...(configFiles ? { configFiles } : {})
    }
  }
}
