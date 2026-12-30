import type { LocalAgent, LocalBinding } from './agent-cli-local-update'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { latestReleaseFor } from './agent-cli-update-plan'
import { homedir } from 'node:os'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import type { OwnAgentCli } from './agent-cli-own-install'
import { agentCliUpdateDefinition } from './agent-cli-update-agents'
import { readAgentCliVersion } from '../agent-launch/preflight/agent-cli-version-probe'
import { statWithoutArchiveLock } from '../filesystem/asar-transparent-fs'
import { fileIdentity } from '../native-chat/agent-model-catalog/agent-command-paths'
import { agentModelCatalogInputStamp } from '../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { BACKGROUND_PROBE_NO_INSTALL_ENV } from '../lib/background-probe-no-install-env'
// An unread version (e.g. a slow first start) is asked again after this, not on every check.
const UNREAD_RETRY_MS = 10 * 60_000
// Each --version starts a full CLI runtime (often Node); a dozen at once spikes memory and CPU.
const versionReads = new PrioritySemaphore(3)
type VersionRead = { stamp: string; file: string | null; version: string | null; at: number }
const versions = new Map<string, VersionRead>()

/** The version last read for this program, without running it; null unless `file` is still the one read. */
export function knownCliVersion(program: string, file: string | null): string | null {
  const known = versions.get(program)
  return known && file && known.file === file ? known.version : null
}

export function localHint(agent: LocalAgent) {
  const bin = agent === 'codex' ? '.local' : '.opencode'
  const program = `${homedir()}/${bin}/bin/${agent}`
  return { program, version: versions.get(program)?.version }
}

/**
 * Runs --version only when the installed file changed, or when an unread version (any version with
 * `recheck`) is due again. Only 'fresh' bypasses both the cache and the fallback.
 */
export async function installedVersion(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  recheck: boolean | 'fresh' = false,
  local?: LocalBinding,
  valid?: () => boolean
): Promise<string | null> {
  const input = {
    program: local?.program ?? cli.program,
    prefixArgs: cli.version.prefixArgs,
    cwd: homedir(),
    env: { ...(local?.env ?? cli.version.env), ...BACKGROUND_PROBE_NO_INSTALL_ENV }
  }
  let file: string | null = null
  const programStamp = await agentModelCatalogInputStamp({
    command: cli.program,
    cwd: input.cwd,
    env: cli.env,
    onExecutable: (identity) => (file = identity && JSON.stringify(identity))
  })
  // A mise shim stays the same file when the CLI it runs moves or is replaced.
  const archive = cli.dshDesktop?.archive
  const installed = archive
    ? await statWithoutArchiveLock(archive)
        .then((info) => [archive, info.ino, info.size, info.ctimeMs, info.mtimeMs])
        .catch(() => null)
    : (await fileIdentity(cli.realPath))?.stamp
  const stamp = JSON.stringify([installed ?? cli.realPath, programStamp])
  const { parseVersion } = agentCliUpdateDefinition(agent)
  const known = recheck === 'fresh' ? undefined : versions.get(cli.program)
  const unchanged = known?.stamp === stamp
  if (unchanged && ((known.version && !recheck) || Date.now() - known.at < UNREAD_RETRY_MS)) {
    return known.version
  }
  const release = await versionReads.acquire(0)
  let read: Awaited<ReturnType<typeof readAgentCliVersion>>
  try {
    if (local && (!(await local.current()) || (valid && !valid()))) {
      return null
    }
    read = parseVersion
      ? await readAgentCliVersion(input, parseVersion)
      : await readAgentCliVersion(input)
  } finally {
    release()
  }
  // Hermes' --version can outlast the probe while it checks for updates itself.
  const version = read.version ?? (unchanged ? known.version : null)
  if (local && ((local.version && local.version !== version) || !(await local.current()))) {
    return null
  }
  versions.set(cli.program, { stamp, file, version, at: Date.now() })
  return version
}

export function forgetInstalledVersion(cli: OwnAgentCli, aliases = false): void {
  versions.delete(cli.program)
  if (aliases) {
    versions.delete(cli.program.replace(/opencode2?$/, 'opencode'))
    versions.delete(cli.program.replace(/opencode2?$/, 'opencode2'))
  }
}

export async function cliRelease(
  agent: AgentCliUpdateAgent,
  cli: OwnAgentCli,
  recheck: boolean
): Promise<{ version: string; latest: string; behind: boolean } | null> {
  const version = await installedVersion(agent, cli, recheck)
  // Which release line is latest can depend on the installed major and installation channel.
  const latest = version ? await latestReleaseFor(agent, cli, version) : null
  if (!version || !latest) {
    return null
  }
  return { version, latest, behind: compareAppVersions(version, latest) < 0 }
}
