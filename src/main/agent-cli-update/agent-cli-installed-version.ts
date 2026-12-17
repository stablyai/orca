import { homedir } from 'node:os'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import type { parseCliVersion } from '../../shared/app-lifecycle/identity/app-version'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import type { OwnAgentCli } from './agent-cli-own-install'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
import { readAgentCliVersion } from '../agent-launch/preflight/agent-cli-version-probe'
import { fileIdentity } from '../native-chat/agent-model-catalog/agent-command-paths'
import { agentModelCatalogInputStamp } from '../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
// An unread version (e.g. a slow first start) is asked again after this, not on every check.
const UNREAD_RETRY_MS = 10 * 60_000
// Each --version starts a full CLI runtime (often Node); a dozen at once spikes memory and CPU.
const versionReads = new PrioritySemaphore(3)
const versions = new Map<string, { stamp: string; version: string | null; at: number }>()

export type CliVersionRead = {
  /** Absolute path of the executable. */
  program: string
  /** Underlying binary when `program` is a shim (e.g. mise), so replacements invalidate the stamp. */
  realPath?: string
  prefixArgs?: readonly string[]
  /** What --version runs with. */
  env: Record<string, string>
  /** What the install stamp reads; defaults to `env`. */
  stampEnv?: Record<string, string>
  parseVersion?: typeof parseCliVersion
}

/**
 * Runs --version only when the installed file changed, or when an unread version (any version with
 * `recheck`) is due again. Only 'fresh' bypasses both the cache and the fallback.
 */
export async function cachedCliVersion(
  read: CliVersionRead,
  recheck: boolean | 'fresh' = false
): Promise<string | null> {
  const cwd = homedir()
  const programStamp = await agentModelCatalogInputStamp({
    command: read.program,
    cwd,
    env: read.stampEnv ?? read.env
  })
  // A mise shim stays the same file when the CLI it runs moves or is replaced.
  const stamp = read.realPath
    ? JSON.stringify([(await fileIdentity(read.realPath))?.stamp ?? read.realPath, programStamp])
    : programStamp
  const known = recheck === 'fresh' ? undefined : versions.get(read.program)
  const unchanged = known?.stamp === stamp
  if (unchanged && ((known.version && !recheck) || Date.now() - known.at < UNREAD_RETRY_MS)) {
    return known.version
  }
  const input = { program: read.program, prefixArgs: read.prefixArgs, cwd, env: read.env }
  const release = await versionReads.acquire(0)
  let result: Awaited<ReturnType<typeof readAgentCliVersion>>
  try {
    result = read.parseVersion
      ? await readAgentCliVersion(input, read.parseVersion)
      : await readAgentCliVersion(input)
  } finally {
    release()
  }
  // Hermes' --version can outlast the probe while it checks for updates itself.
  const version = result.version ?? (unchanged ? known.version : null)
  versions.set(read.program, { stamp, version, at: Date.now() })
  return version
}

export function installedVersion(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  recheck: boolean | 'fresh' = false
): Promise<string | null> {
  return cachedCliVersion(
    {
      program: cli.program,
      realPath: cli.realPath,
      prefixArgs: cli.version.prefixArgs,
      env: cli.version.env,
      stampEnv: cli.env,
      parseVersion: agentCliUpdateDefinition(agent).parseVersion
    },
    recheck
  )
}

export function forgetInstalledVersion(cli: OwnAgentCli): void {
  versions.delete(cli.program)
}
