import { homedir } from 'node:os'
import { delimiter } from 'node:path'
import type { StructuredAgentCommandSettings } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { readWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import type { AcpLaunchSpec } from './acp-launch-contract'

const acpSearchPath = (
  spec: AcpLaunchSpec,
  env: Readonly<Record<string, string>>,
  homePath: string
): string =>
  [
    readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path,
    ...spec.installDirectories({ env, homePath })
  ]
    .filter((entry): entry is string => Boolean(entry))
    .join(delimiter)

export type AcpCommandOptions<R> = {
  commandSettings?: StructuredAgentCommandSettings
  resolveCommand?: R
  homePath?: string
  dataDirectory: string | null
}

export function acpCommandContext<R>(
  spec: AcpLaunchSpec,
  env: Readonly<Record<string, string>>,
  options: AcpCommandOptions<R>
) {
  const homePath = env.HOME ?? env.USERPROFILE ?? options.homePath ?? homedir()
  const pathEnv = acpSearchPath(spec, env, homePath)
  const settings = spec.ignoreAgentCommandSetting ? {} : (options.commandSettings ?? {})
  const stock = {
    command: spec.command,
    ...(options.resolveCommand ? { resolve: options.resolveCommand } : {})
  }
  return { homePath, pathEnv, settings, stock }
}
