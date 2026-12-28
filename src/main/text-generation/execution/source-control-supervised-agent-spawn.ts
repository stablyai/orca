import {
  pathEnvRelativeTo,
  withCliRuntimeOnPath,
  type ResolveCommandOptions
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolveGuestNativeAgentCommand } from '../../codex-cli/command'
import { readWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import { createProviderSpawnSpec } from '../../provider-process/provider-process-supervisor'
import { spawnProviderProcess } from '../../provider-process/provider-process-spawn'
import { guestNativeSpawnEnv } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import type {
  SourceControlAgentSpawnInput,
  SpawnedSourceControlAgentProcess
} from '../source-control-text-generation-types'

/** PATH and home the launcher's native lookup of a bare agent name uses. */
export function nativeAgentLookupOptions(
  input: Pick<SourceControlAgentSpawnInput, 'cwd' | 'useCwdForNative'>,
  env: NodeJS.ProcessEnv
): Pick<ResolveCommandOptions, 'pathEnv' | 'homePath'> {
  if (process.platform === 'win32') {
    return { pathEnv: readWindowsDiscoveryPath(env, 'win32') ?? env.PATH ?? env.Path ?? null }
  }
  // Match native chats' install discovery from the agent's cwd, not Orca's.
  const cwd = (input.useCwdForNative ? input.cwd : undefined) ?? process.cwd()
  return { pathEnv: pathEnvRelativeTo(env.PATH, cwd), homePath: env.HOME }
}

// Supervisor owns the agent group so parent quit/death still stops generation.
export function spawnSupervisedAgent(
  input: SourceControlAgentSpawnInput,
  spawnEnv: NodeJS.ProcessEnv,
  { scriptOwner = false }: { scriptOwner?: boolean } = {}
): SpawnedSourceControlAgentProcess {
  // On a WSL-host orcad, a missing CLI must fail rather than run a Windows shim found via PATH.
  const env = guestNativeSpawnEnv(spawnEnv)
  const cwd = input.useCwdForNative ? input.cwd : undefined
  const binary = input.binary.includes('/')
    ? input.binary
    : resolveGuestNativeAgentCommand(input.binary, nativeAgentLookupOptions(input, env))
  const spec = createProviderSpawnSpec(
    { command: binary, args: input.args, ...(cwd !== undefined ? { cwd } : {}) },
    withCliRuntimeOnPath(binary, env),
    process.platform,
    { lifetime: 'one-shot', scriptOwner }
  )
  const child = spawnProviderProcess(spec)
  return Object.assign(child, { supervised: spec.supervised })
}
