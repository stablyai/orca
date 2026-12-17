import { join } from 'node:path'
import { isDirectory } from '../claude-profile-homes'
// Keep the router setup graph out of scan workers.
import type { ClaudeProfileEnvironment } from './claude-profile-environment'
import type { ClaudeProfileRouter } from './claude-profile-router'
import type { ClaudeWslProfileRouter } from '../wsl/claude-profile-wsl-router'
import type { ClaudeAccountSelectionTarget } from '../../selection/runtime-selection'
import type { ClaudeObservedConfigDirs } from './claude-observed-config-dirs'

let installed: ClaudeProfileRouter | undefined
let environment: ClaudeProfileEnvironment | undefined
let loadRouter: (() => Promise<ClaudeProfileRouter>) | undefined

export function installClaudeProfileEnvironment(
  value: typeof environment,
  load?: typeof loadRouter
): void {
  environment = value
  loadRouter = load
}

export function getClaudeProfileEnvironment(): ClaudeProfileEnvironment | undefined {
  return installed ?? environment
}

export async function readyClaudeProfileEnvironment(): Promise<
  ClaudeProfileEnvironment | undefined
> {
  const profile = getClaudeProfileEnvironment()
  await profile?.envReady
  return profile
}

/** Restored sessions and restarts can launch before any account RPC. */
export async function claudeProfileRouterForLaunch(): Promise<ClaudeProfileRouter | undefined> {
  const router = installed ?? (await loadRouter?.())
  await router?.envReady
  return router
}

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
  const profileEnv = getClaudeProfileEnvironment()?.terminalEnv(target)
  return profileEnv ? { ...env, ...profileEnv } : env
}

/** The user's CLAUDE_CONFIG_DIR from the login shell, folders Orca saw Claude use, and account homes. */
export function claudeProfileHistoryDirs(surface: 'projects' | 'transcripts'): string[] {
  const homes = [
    getClaudeProfileEnvironment()?.userConfigDir(),
    environment?.userConfigDir(process.env),
    ...(installedObserved?.list() ?? []),
    ...(installed?.accountHomes() ?? installedObserved?.accountHomes() ?? [])
  ].filter((home): home is string => Boolean(home))
  return [...new Set(homes.map((home) => join(home, surface)))].filter(isDirectory)
}
