import {
  isAgentProfileName,
  type AgentProfileAgent
} from '../../shared/agent-launch/profiles/agent-profiles'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import { runPreflightCommandInWsl } from '../ipc/preflight/preflight-wsl-command'
import {
  getWslGuestEnvironment,
  type WslGuestAgentProfileHomes
} from '../wsl/execution/wsl-guest-environment'

const WSL_AGENT_PROFILES_TIMEOUT_MS = 10_000
const WSL_PROFILE_HOME_PROBE_BUDGET_MS = 4_000
export const WSL_AGENT_PROFILE_PREFIX = '__ORCA_AGENT_PROFILE__'
export const WSL_CODEX_HOME_PREFIX = '__ORCA_CODEX_HOME__'

/** Lists the guest's profile folders and files; the host validates every printed name. */
export const WSL_AGENT_PROFILE_LIST_SCRIPT = [
  'agent=$1; hermes_override=$2; codex_override=$3; pi_override=$4',
  'case "$agent" in',
  '  hermes)',
  '    home=${hermes_override:-${HERMES_HOME:-$HOME/.hermes}}',
  '    dir=$home/profiles',
  '    [ -d "$dir" ] || exit 0',
  '    for path in "$dir"/*; do',
  '      [ -e "$path" ] || [ -L "$path" ] || continue',
  '      name=${path##*/}',
  '      [ "$name" != default ] || continue',
  '      [ -d "$path" ] || continue',
  '      case "$name" in ""|.*|-*|*[!A-Za-z0-9._-]*) continue;; esac',
  '      [ -e "$dir/.deleted/$name" ] && continue',
  '      live=',
  '      for f in config.yaml .env SOUL.md profile.yaml auth.json state.db; do',
  '        if [ -f "$path/$f" ] || [ -L "$path/$f" ]; then live=1; break; fi',
  '      done',
  '      [ -n "$live" ] || continue',
  `      printf '${WSL_AGENT_PROFILE_PREFIX}%s\\n' "$name"`,
  '    done',
  '    ;;',
  '  omp)',
  '    base=$HOME/${pi_override:-${PI_CONFIG_DIR:-.omp}}',
  '    dir=$base/profiles',
  '    [ -d "$dir" ] || exit 0',
  '    for path in "$dir"/*; do',
  '      [ -e "$path" ] || [ -L "$path" ] || continue',
  '      name=${path##*/}',
  '      [ "$name" != default ] || continue',
  '      [ -d "$path" ] || continue',
  '      case "$name" in ""|.*|-*|*[!A-Za-z0-9._-]*) continue;; esac',
  `      printf '${WSL_AGENT_PROFILE_PREFIX}%s\\n' "$name"`,
  '    done',
  '    ;;',
  '  codex)',
  '    home=${codex_override:-${CODEX_HOME:-$HOME/.codex}}',
  '    [ -d "$home" ] || exit 0',
  '    for path in "$home"/*.config.toml; do',
  '      [ -e "$path" ] || [ -L "$path" ] || continue',
  '      [ -f "$path" ] || continue',
  '      name=${path##*/}',
  '      name=${name%.config.toml}',
  '      case "$name" in ""|.*|-*|*[!A-Za-z0-9._-]*) continue;; esac',
  `      printf '${WSL_AGENT_PROFILE_PREFIX}%s\\n' "$name"`,
  '    done',
  '    ;;',
  'esac'
].join('\n')

export type WslProfileHomeOverrides = {
  hermesHome?: string
  codexHome?: string
  piConfigDir?: string
}

export function resolveWslProfileHomeOverrides(
  overrides: WslProfileHomeOverrides,
  guestHomes?: Readonly<WslGuestAgentProfileHomes>
): WslProfileHomeOverrides {
  return {
    hermesHome: overrides.hermesHome?.trim() || guestHomes?.hermesHome,
    codexHome: overrides.codexHome?.trim() || guestHomes?.codexHome,
    piConfigDir: overrides.piConfigDir?.trim() || guestHomes?.piConfigDir
  }
}

async function readWslGuestProfileHomes(
  distro: string | undefined
): Promise<Readonly<WslGuestAgentProfileHomes> | undefined> {
  try {
    return (await getWslGuestEnvironment(distro, WSL_PROFILE_HOME_PROBE_BUDGET_MS))
      ?.agentProfileHomes
  } catch {
    return undefined
  }
}

export function parseWslAgentProfiles(agent: AgentProfileAgent, stdout: string): string[] {
  const profiles = new Set<string>()
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith(WSL_AGENT_PROFILE_PREFIX)) {
      continue
    }
    const name = line.slice(WSL_AGENT_PROFILE_PREFIX.length)
    if (isAgentProfileName(agent, name)) {
      profiles.add(name)
    }
  }
  return [...profiles].sort()
}

export async function resolveWslCodexHomePath(
  target: WslPreflightTarget,
  codexHomeOverride?: string
): Promise<string | null> {
  try {
    const codexHome =
      codexHomeOverride?.trim() || (await readWslGuestProfileHomes(target.distro))?.codexHome
    const script = [
      'home=$1',
      'home=${home:-${CODEX_HOME:-$HOME/.codex}}',
      `printf '${WSL_CODEX_HOME_PREFIX}%s\\n' "$home"`
    ].join('\n')
    const command = [
      'sh',
      '-c',
      quotePosixShell(script),
      'orca-codex-home',
      quotePosixShell(codexHome ?? '')
    ].join(' ')
    const result = await runPreflightCommandInWsl(target, command, WSL_AGENT_PROFILES_TIMEOUT_MS)
    const line = result.stdout
      .split(/\r?\n/)
      .find((entry) => entry.startsWith(WSL_CODEX_HOME_PREFIX))
    return line ? line.slice(WSL_CODEX_HOME_PREFIX.length) : null
  } catch {
    return null
  }
}

export async function listWslAgentProfiles(
  target: WslPreflightTarget,
  agent: AgentProfileAgent,
  overrides: WslProfileHomeOverrides
): Promise<string[]> {
  try {
    const needsGuestHomes =
      agent === 'hermes'
        ? !overrides.hermesHome?.trim()
        : agent === 'codex'
          ? !overrides.codexHome?.trim()
          : !overrides.piConfigDir?.trim()
    const homes = resolveWslProfileHomeOverrides(
      overrides,
      needsGuestHomes ? await readWslGuestProfileHomes(target.distro) : undefined
    )
    const command = [
      'sh',
      '-c',
      quotePosixShell(WSL_AGENT_PROFILE_LIST_SCRIPT),
      'orca-profiles',
      quotePosixShell(agent),
      quotePosixShell(homes.hermesHome ?? ''),
      quotePosixShell(homes.codexHome ?? ''),
      quotePosixShell(homes.piConfigDir ?? '')
    ].join(' ')
    const result = await runPreflightCommandInWsl(target, command, WSL_AGENT_PROFILES_TIMEOUT_MS)
    return parseWslAgentProfiles(agent, result.stdout)
  } catch {
    return []
  }
}
