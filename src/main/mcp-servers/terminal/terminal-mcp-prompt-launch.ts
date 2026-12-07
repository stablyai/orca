// `orca agent exec`: an agent typed at a local Orca terminal's prompt gets the launch a + button
// gives it, Orca's servers for that terminal's workspace, decided by withTerminalMcpServers.
import { isAbsolute } from 'node:path'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  quoteStartupArg,
  tokenizeStartupCommand
} from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { probeOpenCodeLaunchCapabilities } from '../../opencode/model-launch/opencode-launch-capabilities'
import { terminalMcpLaunchDir } from './terminal-mcp-launch-files'
import { terminalMcpPanes } from './terminal-mcp-panes'
import { withTerminalMcpServers } from './terminal-mcp-launch'

export type TerminalMcpPromptLaunchInput = {
  agent: TuiAgent
  /** The real binary the shim found, absolute. */
  executable: string
  args: readonly string[]
  cwd: string
  /** The shell's env, which the agent runs with. */
  env: Readonly<Record<string, string>>
  /** The local, native terminal it was typed in. */
  pty: { ptyId: string; worktreeId: string | null }
}

/** What the agent runs instead; null to run it as typed. */
export type TerminalMcpPromptLaunch = { argv: string[]; env: Record<string, string> } | null

export async function terminalMcpPromptLaunch(
  input: TerminalMcpPromptLaunchInput
): Promise<TerminalMcpPromptLaunch> {
  // An Orca launch already passed its servers' file (Claude, Copilot, Amp, Pi); Codex's `-c` and
  // OpenCode's inline config are read as the agent's own below, so those skip themselves.
  const launchDir = terminalMcpLaunchDir()
  if (!isAbsolute(input.executable) || input.args.some((arg) => arg.includes(launchDir))) {
    return null
  }
  const env = { ...input.env }
  // The agent runs with the shell's env alone, not this process's.
  const envToDelete = Object.keys(process.env).filter((key) => !Object.hasOwn(env, key))
  const command = [input.executable, ...input.args]
    .map((arg) => quoteStartupArg(arg, 'posix'))
    .join(' ')
  // As a + launch learns first: OpenCode 2 nests its servers and needs a server of its own.
  if (
    (input.agent === 'opencode' || input.agent === 'opencode2') &&
    env.ORCA_OPENCODE_PLUGIN_API === undefined
  ) {
    const found = await probeOpenCodeLaunchCapabilities({
      command,
      agent: input.agent,
      env,
      cwd: input.cwd
    }).catch(() => null)
    if (found && found.pluginApi !== 'unknown') {
      env.ORCA_OPENCODE_PLUGIN_API = found.pluginApi
    }
  }
  const result = await withTerminalMcpServers({
    launchAgent: input.agent,
    command,
    env,
    envToDelete,
    shell: 'posix',
    cwd: input.cwd,
    worktreeId: input.pty.worktreeId ?? undefined,
    connectionId: undefined,
    isFreshLaunch: true,
    codexHome: null
  })
  const added = Object.fromEntries(
    Object.entries(env).filter(([key, value]) => input.env[key] !== value)
  )
  let launch: TerminalMcpPromptLaunch = null
  if (result.command !== command || Object.keys(added).length > 0) {
    const parsed = result.command ? tokenizeStartupCommand(result.command, 'posix') : null
    // Only the binary the shim found runs, or the shim could find itself again.
    if (!parsed?.ok || parsed.tokens[0] !== input.executable) {
      return null
    }
    launch = { argv: parsed.tokens, env: added }
  }
  // A null fingerprint: nothing of the list reached it, so an earlier launch's record stays.
  if (result.pane?.fingerprint != null) {
    terminalMcpPanes.record(input.pty.ptyId, result.pane)
  }
  return launch
}
