import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { latestReleaseFor } from './agent-cli-update-plan'
import { homedir } from 'node:os'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import type { OwnAgentCli } from './agent-cli-own-install'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
import { readAgentCliVersion } from '../agent-launch/preflight/agent-cli-version-probe'
import { fileIdentity } from '../native-chat/agent-model-catalog/agent-command-paths'
import { agentModelCatalogInputStamp } from '../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../lib/background-probe-no-install-env'
// An unread version (e.g. a slow first start) is asked again after this, not on every check.
const UNREAD_RETRY_MS = 10 * 60_000
// Each --version starts a full CLI runtime (often Node); a dozen at once spikes memory and CPU.
const versionReads = new PrioritySemaphore(3)
const versions = new Map<string, { stamp: string; version: string | null; at: number }>()

/**
 * Runs --version only when the installed file changed, or when an unread version (any version with
 * `recheck`) is due again. Only 'fresh' bypasses both the cache and the fallback.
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
    env: { ...cli.version.env, ...BACKGROUND_PROBE_NO_INSTALL_ENV }
  }
  const programStamp = await agentModelCatalogInputStamp({
    command: cli.program,
    cwd: input.cwd,
    env: cli.env
  })
  // A mise shim stays the same file when the CLI it runs moves or is replaced.
  const installed = await fileIdentity(cli.realPath)
  const bundleStamps = cli.dshDesktop
    ? await Promise.all(
        cli.dshDesktop.versionStampPaths.map(
          async (path) => (await fileIdentity(path))?.stamp ?? null
        )
      )
    : null
  const stamp = JSON.stringify(
    bundleStamps
      ? [installed?.stamp ?? cli.realPath, programStamp, bundleStamps]
      : [installed?.stamp ?? cli.realPath, programStamp]
  )
  const { parseVersion } = agentCliUpdateDefinition(agent)
  const known = recheck === 'fresh' ? undefined : versions.get(cli.program)
  const unchanged = known?.stamp === stamp
  if (unchanged && ((known.version && !recheck) || Date.now() - known.at < UNREAD_RETRY_MS)) {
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
  const version = read.version ?? (unchanged ? known.version : null)
  versions.set(cli.program, { stamp, version, at: Date.now() })
  return version
}

export function forgetInstalledVersion(cli: OwnAgentCli): void {
  versions.delete(cli.program)
}

export async function cliRelease(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  recheck: boolean | 'fresh'
): Promise<{ version: string; latest: string; behind: boolean } | null> {
  const version = await installedVersion(agent, cli, recheck)
  // Which release line is latest can depend on the installed major and installation channel.
  const latest = version ? await latestReleaseFor(agent, cli, version) : null
  if (!version || !latest) {
    return null
  }
  return { version, latest, behind: compareAppVersions(version, latest) < 0 }
}
