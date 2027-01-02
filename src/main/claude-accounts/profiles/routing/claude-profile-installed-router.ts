import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isDirectory } from '../claude-profile-homes'
// Keep the router setup graph out of scan workers.
import type { ClaudeProfileRouter } from './claude-profile-router'
import type { ClaudeWslProfileRouter } from '../wsl/claude-profile-wsl-router'
import type { ClaudeAccountSelectionTarget } from '../../selection/runtime-selection'
import type { ClaudeObservedConfigDirs } from './claude-observed-config-dirs'
import {
  CLAUDE_LAUNCH_ACCOUNT_PIN_ENV,
  claudeLaunchAccountPin
} from '#shared/agent-accounts/launch-account-pin'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '#shared/agent-accounts/claude/claude-profile-routing'

let installed: ClaudeProfileRouter | undefined

/** Installed only in the desktop process. */
export function installClaudeProfileRouter(router: ClaudeProfileRouter | undefined): void {
  installed = router
}

export function getClaudeProfileRouter(): ClaudeProfileRouter | undefined {
  return installed
}

let installedObserved: ClaudeObservedConfigDirs | undefined

export function installClaudeObservedConfigDirs(dirs: ClaudeObservedConfigDirs | undefined): void {
  installedObserved = dirs
}

export function getClaudeObservedConfigDirs(): ClaudeObservedConfigDirs | undefined {
  return installedObserved
}

let installedWsl: ClaudeWslProfileRouter | undefined

export function installClaudeWslProfileRouter(router: ClaudeWslProfileRouter | undefined): void {
  installedWsl = router
}

export function getClaudeWslProfileRouter(): ClaudeWslProfileRouter | undefined {
  return installedWsl
}

export function withClaudeProfileTerminalEnv<Env extends Record<string, string> | undefined>(
  env: Env,
  target: ClaudeAccountSelectionTarget
): Env | Record<string, string> {
  const pinned = claudeLaunchAccountPin(env)
  if (pinned) {
    return withPinnedClaudeConfigDir(env ?? {}, pinned)
  }
  const profileEnv = installed?.terminalEnv(target)
  return profileEnv ? { ...env, ...profileEnv } : env
}

/** No pointer: the shell's `claude` then runs on this folder and never re-reads the host's choice. */
function withPinnedClaudeConfigDir(
  env: Record<string, string>,
  configDir: string
): Record<string, string> {
  const {
    [CLAUDE_LAUNCH_ACCOUNT_PIN_ENV]: _pin,
    [CLAUDE_PROFILE_POINTER_ENV]: _pointer,
    [CLAUDE_INJECTED_CONFIG_DIR_ENV]: _injected,
    ...rest
  } = env
  return { ...rest, CLAUDE_CONFIG_DIR: configDir }
}

/** The user's CLAUDE_CONFIG_DIR from the login shell, folders Orca saw Claude use, and account homes. */
export function claudeProfileHistoryDirs(surface: 'projects' | 'transcripts'): string[] {
  const dirs = historyDirsIn(installed?.accountHomes(), surface).filter(isDirectory)
  return dirs.filter((dir, index) => dirs.indexOf(dir) === index)
}

/** Throws when one of those folders can't be checked, or links to one that isn't in `scanned`:
 *  `claudeProfileHistoryDirs` leaves both out like a missing one. */
export async function assertClaudeProfileHistoryScanned(
  surface: 'projects' | 'transcripts',
  scanned: readonly string[]
): Promise<void> {
  const accountHomes = await installed?.accountHomesAsync({ strictErrors: true })
  // A missing folder holds nothing, so null is covered too.
  const covered = new Set([null, ...(await Promise.all(scanned.map(realPathUnlessAbsent)))])
  for (const dir of historyDirsIn(accountHomes, surface)) {
    if (!covered.has(await realPathUnlessAbsent(dir))) {
      throw new Error(`Claude history is not scanned: ${dir}`)
    }
  }
}

const realPathUnlessAbsent = (path: string): Promise<string | null> =>
  realpath(path).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })

const historyDirsIn = (accountHomes: readonly string[] = [], surface: string): string[] =>
  [installed?.userConfigDir(), ...(installedObserved?.list() ?? []), ...accountHomes].flatMap(
    (home) => (home ? [join(home, surface)] : [])
  )
