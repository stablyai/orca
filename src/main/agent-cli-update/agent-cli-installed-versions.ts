// Installed versions of every detected agent CLI on this host or one of its WSL distros, for Settings.

import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgentDetectionRuntime } from '../../shared/agent-launch/catalog/tui-agent-config-types'
import {
  isDetectionUnsupportedInRuntime,
  KNOWN_TUI_AGENT_DETECTION_COMMANDS
} from '../../shared/agent-launch/catalog/tui-agent-detection-commands'
import { isAgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { parseCliVersion } from '../../shared/app-lifecycle/identity/app-version'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { buildPosixCommandPathLookupScript } from '../../shared/shell/command-resolution/posix-command-path-lookup'
import { buildPosixFallbackPathPrelude } from '../../shared/shell/command-resolution/posix-version-manager-bin-dirs'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { resolveHostStructuredAgentLaunchEnvironment } from '../runtime/agent-session/launch/structured-agent-launch-support'
import { overrideExecutableToken } from '../preflight/installed-agent-detection'
import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import { runWslProcess } from '../wsl/execution/wsl-runner'
import { assertWslDistroRunningForExec } from '../wsl/discovery/wsl-background-exec-gate'
import { findOwnAgentCli, type AgentCliUpdateSettings } from './agent-cli-own-install'
import { cachedCliVersion, installedVersion } from './agent-cli-installed-version'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'

export type InstalledAgentVersions = {
  /** Each agent whose CLI answered --version. */
  versions: Partial<Record<TuiAgent, string>>
  /** Agents with no CLI of their own found at all, as opposed to one that did not answer. */
  missing: TuiAgent[]
}

type HostRead = { found: false } | { found: true; version: string | null }

export type InstalledAgentVersionOptions = {
  /** Runs every --version again, as Refresh does. */
  fresh?: boolean
  /** Reads the CLIs inside this WSL distro instead of this host's own. */
  wsl?: WslPreflightTarget | null
}

// A distro has no install stamp to read without starting it, so its answer is kept this long.
const WSL_TTL_MS = 10 * 60_000
// Each Command edit or agent list makes a new key; only the newest few are worth keeping.
const WSL_MAX_READS = 16
const WSL_TIMEOUT_MS = 30_000
const WSL_PER_CLI_TIMEOUT_S = 5
const WSL_MARKER = '__ORCA_AGENT_VERSION__'
const wslReads = new Map<string, { at: number; versions: Promise<InstalledAgentVersions> }>()

function parserFor(agent: TuiAgent): typeof parseCliVersion {
  return (
    (isAgentCliUpdateAgent(agent) && agentCliUpdateDefinition(agent).parseVersion) ||
    parseCliVersion
  )
}

/** What a terminal launch would find: the Command override alone, else each detection command in turn. */
function candidateCommands(
  agent: TuiAgent,
  settings: AgentCliUpdateSettings,
  runtime: TuiAgentDetectionRuntime
): string[] {
  const override = overrideExecutableToken(
    settings.agentCmdOverrides?.[agent],
    runtime === 'wsl' ? 'linux' : process.platform
  )
  if (override) {
    return [override]
  }
  return KNOWN_TUI_AGENT_DETECTION_COMMANDS.filter(
    (command) => command.id === agent && !isDetectionUnsupportedInRuntime(command, runtime)
  ).map((command) => command.cmd)
}

/** Versions of the agents among `requested` whose CLI answered --version, and those with no CLI found. */
export async function readInstalledAgentVersions(
  requested: readonly string[],
  settings: AgentCliUpdateSettings,
  options: InstalledAgentVersionOptions = {}
): Promise<InstalledAgentVersions> {
  // Disabled agents are listed in Settings too, so they are read like the rest.
  const agents = [...new Set(requested)].filter((agent): agent is TuiAgent => isTuiAgent(agent))
  if (agents.length === 0) {
    return { versions: {}, missing: [] }
  }
  if (options.wsl) {
    return readWslVersions(agents, settings, options.wsl, options.fresh === true)
  }
  const recheck = options.fresh ? 'fresh' : false
  const reads = await Promise.all(
    agents.map((agent) =>
      readHostVersion(agent, settings, recheck).catch((error: unknown): HostRead => {
        console.warn(`[agent-cli-version] ${agent} not read:`, error)
        return { found: true, version: null }
      })
    )
  )
  return collect(agents, (agent) => reads[agents.indexOf(agent)])
}

function collect(
  agents: readonly TuiAgent[],
  readOf: (agent: TuiAgent) => HostRead
): InstalledAgentVersions {
  const result: InstalledAgentVersions = { versions: {}, missing: [] }
  for (const agent of agents) {
    const read = readOf(agent)
    if (!read.found) {
      result.missing.push(agent)
    } else if (read.version) {
      result.versions[agent] = read.version
    }
  }
  return result
}

async function readHostVersion(
  agent: TuiAgent,
  settings: AgentCliUpdateSettings,
  recheck: 'fresh' | false
): Promise<HostRead> {
  const commands = candidateCommands(agent, settings, process.platform)
  const overridden = Boolean(settings.agentCmdOverrides?.[agent]?.trim())
  // The update check's own read, so both share one --version per install; a Command override always wins.
  if (isAgentCliUpdateAgent(agent) && !overridden) {
    const own = await findOwnAgentCli(agent, settings)
    if (own) {
      return { found: true, version: await installedVersion(agent, own, recheck) }
    }
  }
  const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
  const homePath = env.HOME ?? env.USERPROFILE ?? homedir()
  for (const command of commands) {
    const expanded =
      command.startsWith('~/') || (process.platform === 'win32' && command.startsWith('~\\'))
        ? join(homePath, command.slice(2))
        : command
    const program = await resolveCliCommandAsync(expanded, {
      pathEnv: env.PATH ?? env.Path ?? null,
      homePath
    })
    if (isAbsolute(program)) {
      const version = await cachedCliVersion(
        { program, env, parseVersion: parserFor(agent) },
        recheck
      )
      return { found: true, version }
    }
  }
  return { found: false }
}

/** One guest script finds and runs each CLI, so a settings visit starts the distro's shell once. */
function buildWslVersionScript(
  commands: readonly (readonly [string, readonly string[]])[]
): string {
  const lookup = buildPosixCommandPathLookupScript(
    { kind: 'shell-variable', name: '_orca_cmd' },
    { skipWindowsMountDirs: true }
  )
  const blocks = commands.map(([agent, candidates]) => {
    // The first candidate found wins; the guest shell expands `~` as a terminal would.
    const tries = candidates.map((command) =>
      [
        'if [ -z "$_orca_found" ]; then',
        command.startsWith('~/')
          ? `_orca_cmd="$HOME"/${quotePosixShell(command.slice(2))}`
          : `_orca_cmd=${quotePosixShell(command)}`,
        lookup,
        '_orca_found=$resolved',
        'fi'
      ].join('\n')
    )
    return [
      '_orca_found=',
      ...tries,
      'if [ -n "$_orca_found" ]; then',
      '_orca_out=$($_orca_timeout "$_orca_found" --version 2>&1 </dev/null)',
      '_orca_status=$?',
      `printf '${WSL_MARKER}\\t%s\\t%s\\n' ${quotePosixShell(agent)} "$_orca_status"`,
      `printf '%s\\n' "$_orca_out" | head -c 4096`,
      "printf '\\n'",
      'fi'
    ].join('\n')
  })
  return [
    buildPosixFallbackPathPrelude(),
    `if command -v timeout >/dev/null 2>&1; then _orca_timeout="timeout ${WSL_PER_CLI_TIMEOUT_S}"; else _orca_timeout=; fi`,
    ...blocks
  ].join('\n')
}

/** Each found agent's --version output from the script's stdout; null when its CLI did not exit 0. */
function parseWslVersionOutput(stdout: string): Map<string, string | null> {
  const outputs = new Map<string, string | null>()
  let current: { agent: string; lines: string[] } | null = null
  const finish = (): void => {
    if (current) {
      outputs.set(current.agent, current.lines.join('\n'))
    }
  }
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith(`${WSL_MARKER}\t`)) {
      finish()
      const [, agent, status] = line.split('\t')
      current = status === '0' && agent ? { agent, lines: [] } : null
      if (agent && !current) {
        outputs.set(agent, null)
      }
      continue
    }
    current?.lines.push(line)
  }
  finish()
  return outputs
}

function pruneWslReads(now: number): void {
  for (const [key, read] of wslReads) {
    if (now - read.at >= WSL_TTL_MS) {
      wslReads.delete(key)
    }
  }
  // Insertion order is age order, so the oldest go first.
  for (const key of wslReads.keys()) {
    if (wslReads.size < WSL_MAX_READS) {
      break
    }
    wslReads.delete(key)
  }
}

function readWslVersions(
  agents: readonly TuiAgent[],
  settings: AgentCliUpdateSettings,
  wsl: WslPreflightTarget,
  fresh: boolean
): Promise<InstalledAgentVersions> {
  const commands = agents.map(
    (agent) => [agent, candidateCommands(agent, settings, 'wsl')] as const
  )
  const key = JSON.stringify([wsl.distro ?? null, commands])
  const now = Date.now()
  pruneWslReads(now)
  const known = wslReads.get(key)
  if (known && !fresh) {
    return known.versions
  }
  wslReads.delete(key)
  // Settings is background work: it must not start a stopped distro, so a stopped one answers nothing.
  const versions = assertWslDistroRunningForExec(wsl.distro)
    .then(() =>
      runWslProcess({
        distro: wsl.distro,
        loginPath: 'preferred',
        script: buildWslVersionScript(commands),
        shell: 'sh',
        timeoutMs: WSL_TIMEOUT_MS
      })
    )
    .then(
      (result) => {
        const outputs = parseWslVersionOutput(result.stdout)
        // A timed-out or failed script may stop before an agent, so only a finished one proves it missing.
        const complete = !result.timedOut && result.code === 0
        return collect(agents, (agent): HostRead => {
          const output = outputs.get(agent)
          if (output === undefined) {
            return complete ? { found: false } : { found: true, version: null }
          }
          return { found: true, version: parserFor(agent)(output) }
        })
      },
      (error: unknown): InstalledAgentVersions => {
        console.warn('[agent-cli-version] WSL versions not read:', error)
        wslReads.delete(key)
        return { versions: {}, missing: [] }
      }
    )
  wslReads.set(key, { at: now, versions })
  return versions
}
