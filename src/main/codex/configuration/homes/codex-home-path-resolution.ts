import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../../../shared/file-access/absolute-dir-override'
import {
  isLegacySharedCodexHome,
  isPerAccountManagedCodexHome
} from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import {
  LINKED_MANAGED_HOME_MARKER,
  MANAGED_HOME_MARKER
} from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { observe, observeResolvedPathEntry } from '../codex-path-observation'

export const CODEX_GLOBAL_INSTRUCTIONS_ENTRY = 'AGENTS.md'

// The Codex app installs these under ~/.codex; Codex rejects them from any other home.
export const CODEX_BUNDLED_MARKETPLACES_ENTRY = join('.tmp', 'bundled-marketplaces')
export const CODEX_BUNDLED_MARKETPLACE_NAMES = ['openai-bundled', 'openai-bundled-alpha'] as const

export const CODEX_SKILLS_ENTRY = 'skills'
export const CODEX_SYSTEM_SKILLS_DIR = '.system'

export const CODEX_SYSTEM_RESOURCE_ENTRIES = [
  CODEX_SKILLS_ENTRY,
  'hooks',
  'plugins',
  'plugin-state',
  'profile-v2',
  'themes',
  'prompts',
  CODEX_BUNDLED_MARKETPLACES_ENTRY,
  CODEX_GLOBAL_INSTRUCTIONS_ENTRY
] as const

export function getSystemCodexHomePath(): string {
  return join(homedir(), '.codex')
}

/** Path only; use when a read-only caller must not materialize the mirror. */
export function resolveOrcaManagedCodexHomePath(): string {
  return join(getOrcaUserDataPath(), 'codex-runtime-home', 'home')
}

/**
 * The config an Orca-launched local Codex reads trust from, then the ~/.codex one it is mirrored
 * from, in the hook installer's lock order.
 */
export function getLocalCodexTrustConfigFiles(
  agentHome: string,
  launchCodexHome?: string | null
): string[] {
  const systemHome = join(agentHome, '.codex')
  // A launch without an Orca-selected home runs on ~/.codex, never on the shared managed home.
  return [...new Set([launchCodexHome || systemHome, systemHome])].map((home) =>
    join(home, 'config.toml')
  )
}

export function getCodexSessionBackfillStateDirPath(): string {
  return join(getOrcaUserDataPath(), 'codex-session-backfill')
}

export function getOrcaUserDataPath(): string {
  if (process.env.ORCA_USER_DATA_PATH) {
    return process.env.ORCA_USER_DATA_PATH
  }
  // Offline CLI hooks run outside Electron and must resolve the same userData path.
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'orca')
  }
  if (process.platform === 'win32') {
    return join(process.env.APPDATA?.trim() || join(homedir(), 'AppData', 'Roaming'), 'orca')
  }
  const xdgConfigHome = process.env.XDG_CONFIG_HOME
  return join(xdgConfigHome?.trim() ? xdgConfigHome : join(homedir(), '.config'), 'orca')
}

function isOrcaCodexHome(homePath: string): boolean {
  return isPerAccountManagedCodexHome(homePath) || isLegacySharedCodexHome(homePath)
}

/** The CODEX_HOME Orca inherited from the user; null when unset, the default, or injected by Orca. */
function getUserCodexHomeOverride(): string | null {
  const { CODEX_HOME: inherited, ORCA_CODEX_HOME: injected } = process.env
  const systemHomePath = getSystemCodexHomePath()
  const homePath = resolve(resolveAbsoluteDirOverride(inherited, systemHomePath))
  return homePath === systemHomePath || inherited === injected || isOrcaCodexHome(homePath)
    ? null
    : homePath
}

/** Where the user keeps AGENTS.md; null when that cannot be read or told apart from an Orca home. */
export function resolveGlobalInstructionsHome(systemHomePath: string): string | null {
  const userHome = getUserCodexHomeOverride()
  if (!userHome) {
    return systemHomePath
  }
  const instructions = observeResolvedPathEntry(join(userHome, CODEX_GLOBAL_INSTRUCTIONS_ENTRY))
  const realHome = observe(() => realpathSync.native(userHome))
  const markers = [MANAGED_HOME_MARKER, LINKED_MANAGED_HOME_MARKER].map(
    (name) => observe(() => lstatSync(join(userHome, name))).kind
  )
  if (
    instructions.kind === 'absent' ||
    (instructions.kind === 'present' && !instructions.value.isFile()) ||
    (realHome.kind === 'present' && isOrcaCodexHome(realHome.value)) ||
    markers.includes('present')
  ) {
    return systemHomePath
  }
  return [instructions.kind, realHome.kind, ...markers].includes('indeterminate') ? null : userHome
}
