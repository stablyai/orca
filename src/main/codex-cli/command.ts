import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { resolveCliCommand } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  resolveGuestNativeProgram,
  resolveGuestNativeProgramAsync
} from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { WINDOWS_ONLY_AGENT_CLI_DIR } from './windows-only-agent-cli'
import { isAbsolute } from 'node:path'
import {
  managedAgentCommand,
  type ManagedAgentCliId
} from '../managed-agent-cli/managed-agent-cli-registry'

export {
  getVersionManagerBinPaths,
  resolveCliCommand,
  resolveCliCommands,
  resolveExecutableCommand,
  withCliRuntimeOnPath
} from '../../shared/shell/command-resolution/node-cli-command-resolution'
export { WINDOWS_ONLY_AGENT_CLI_DIR } from './windows-only-agent-cli'

type ResolveCommandOptions = NonNullable<Parameters<typeof resolveCliCommand>[1]>

/**
 * On a WSL-host orcad, a Windows-only copy reads as not installed: a path every spawn (ENOENT) and
 * stat reports missing, never a bare name the spawn's own PATH search would take to the Windows
 * shim. Unchanged wherever there are no Windows drive mounts.
 */
export function resolveGuestNativeAgentCommand(
  name: string,
  options: ResolveCommandOptions = {},
  mounts?: readonly string[]
): string {
  return (
    resolveGuestNativeProgram(name, options, resolveCliCommand, mounts) ??
    `${WINDOWS_ONLY_AGENT_CLI_DIR}/${name}`
  )
}

export async function resolveGuestNativeAgentCommandAsync(
  name: string,
  options: ResolveCommandOptions = {},
  mounts?: readonly string[]
): Promise<string> {
  return (
    (await resolveGuestNativeProgramAsync(name, options, resolveCliCommandAsync, mounts)) ??
    `${WINDOWS_ONLY_AGENT_CLI_DIR}/${name}`
  )
}

/** The user's own install wins; Orca's copy serves hosts that have none. */
function orUseManagedCopy(agent: ManagedAgentCliId, resolved: string): string {
  return isAbsolute(resolved) && !resolved.startsWith(WINDOWS_ONLY_AGENT_CLI_DIR)
    ? resolved
    : (managedAgentCommand(agent) ?? resolved)
}

export function resolveCodexCommand(options: ResolveCommandOptions = {}): string {
  return orUseManagedCopy('codex', resolveGuestNativeAgentCommand('codex', options))
}

export async function resolveCodexCommandAsync(
  options: ResolveCommandOptions = {}
): Promise<string> {
  return orUseManagedCopy('codex', await resolveGuestNativeAgentCommandAsync('codex', options))
}

/** Per-spawn lookup off the event loop across all platforms. */
export async function resolveCodexCommandForSpawn(): Promise<string> {
  return resolveCodexCommandAsync()
}

export function resolveClaudeCommand(options: ResolveCommandOptions = {}): string {
  return orUseManagedCopy('claude', resolveGuestNativeAgentCommand('claude', options))
}

export async function resolveClaudeCommandAsync(
  options: ResolveCommandOptions = {}
): Promise<string> {
  return orUseManagedCopy('claude', await resolveGuestNativeAgentCommandAsync('claude', options))
}
