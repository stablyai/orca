import { homedir } from 'node:os'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { readAgentCliVersion } from '../agent-launch/preflight/agent-cli-version-probe'
import { agentModelCatalogInputStamp } from '../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { agentCliUpdateDefinition, type AgentCliUpdatePlan } from './agent-cli-update-agents'
import type { OwnAgentCli } from './agent-cli-own-install'
import { latestAgentCliRelease } from './agent-cli-latest-release'

// An unread version (e.g. a slow first start) is asked again after this, not on every check.
const UNREAD_RETRY_MS = 10 * 60_000
// Each --version starts a full CLI runtime (often Node); a dozen at once spikes memory and CPU.
const versionReads = new PrioritySemaphore(3)
const versions = new Map<
  string,
  {
    stamp: string
    version: string | null
    at: number
    installKey: string
    agent: AgentCliUpdateAgent
  }
>()
/**
 * Runs --version only when the installed file changed, or when an unread version (any version with
 * `recheck`) is due again. A failed recheck keeps the version it last read.
 */
export async function installedVersion(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  recheck: boolean | 'fresh' = false
): Promise<string | null> {
  const input = {
    program: cli.program,
    prefixArgs: cli.version.prefixArgs,
    cwd: homedir(),
    env: cli.version.env
  }
  const stamp = await agentModelCatalogInputStamp({
    command: cli.program,
    cwd: input.cwd,
    env: cli.env,
    configFiles: cli.backingPaths
  })
  const { parseVersion } = agentCliUpdateDefinition(agent)
  const known = versions.get(cli.program)
  const unchanged = known?.stamp === stamp
  if (
    recheck !== 'fresh' &&
    unchanged &&
    ((known.version && !recheck) || Date.now() - known.at < UNREAD_RETRY_MS)
  ) {
    return known.version
  }
  const release = await versionReads.acquire(0)
  let read: Awaited<ReturnType<typeof readAgentCliVersion>>
  try {
    read = parseVersion
      ? await readAgentCliVersion(input, parseVersion)
      : await readAgentCliVersion(input)
  } finally {
    release()
  }
  // Hermes' --version can outlast the probe while it checks for updates itself.
  const version = read.version ?? (recheck !== 'fresh' && unchanged ? known.version : null)
  versions.set(cli.program, { stamp, version, at: Date.now(), installKey: installKey(cli), agent })
  return version
}

export function updatePlan(agent: AgentCliUpdateAgent, cli: OwnAgentCli, version: string) {
  return agentCliUpdateDefinition(agent).plan(version, cli.realPath)
}

export function planCommand(cli: OwnAgentCli, plan: AgentCliUpdatePlan): string {
  return plan.runnable ? [cli.command, ...plan.args].join(' ') : plan.command
}

export async function latestRelease(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  installed: string,
  retryMissing = false
): Promise<string | null> {
  return latestAgentCliRelease(
    await agentCliUpdateDefinition(agent).latest(installed, cli.realPath),
    retryMissing
  )
}

export function installKey(cli: OwnAgentCli): string {
  const path = cli.realPath.replaceAll('\\', '/')
  const normalized = process.platform === 'win32' ? path.toLowerCase() : path
  const packageRoot = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(normalized)?.[1]
  const brewKeg = /^(.*\/(?:Cellar|Caskroom)\/[^/]+)\//.exec(normalized)?.[1]
  const claudeNative = /^(.*\/\.local\/share\/claude\/versions)\/\d+\.\d+\.\d+(?:-[\w.-]+)?$/.exec(
    normalized
  )?.[1]
  return packageRoot ?? brewKeg ?? claudeNative ?? normalized
}

export function expireInstallVersions(
  key: string,
  agent: AgentCliUpdateAgent
): ReadonlySet<AgentCliUpdateAgent> {
  const aliases = new Set([agent])
  for (const [program, entry] of versions) {
    if (entry.installKey === key) {
      aliases.add(entry.agent)
      versions.delete(program)
    }
  }
  return aliases
}
