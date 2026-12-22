import { resolveCustomCodexHome } from './codex-home-override'
import {
  readBashStartupEnvVar,
  readShellStartupEnvVar
} from '../../../pty/shell-startup/shell-startup-env'
import {
  readPowerShellProfileEnvValues,
  UNEVALUABLE_PROFILE_VALUE
} from '../../../pty/shell-startup/powershell-profile-env'

export function hasCustomCodexHomeOverride(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  return Boolean(resolveCustomCodexHome(env, platform))
}

function launchHomeEnv(launchEnv: NodeJS.ProcessEnv | undefined, platform: NodeJS.Platform) {
  return {
    CODEX_HOME: getLaunchEnvValue(launchEnv, 'CODEX_HOME', platform),
    ORCA_CODEX_HOME: getLaunchEnvValue(launchEnv, 'ORCA_CODEX_HOME', platform)
  }
}

export function assertMatchingCodexLaunchHome(
  launchEnv?: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  shellCodexHomes: (string | undefined)[] = [],
  systemEnv: NodeJS.ProcessEnv = process.env
): void {
  const homeEnv = launchHomeEnv(launchEnv, platform)
  const inherited = resolveCustomCodexHome(systemEnv, platform)
  const requested = resolveCustomCodexHome(homeEnv, platform)
  const normalize = (path?: string) => (platform === 'win32' ? path?.toLowerCase() : path)
  const shellMismatch = shellCodexHomes.some(
    (codexHome) =>
      codexHome !== undefined &&
      (codexHome === UNEVALUABLE_PROFILE_VALUE ||
        normalize(resolveCustomCodexHome({ ...homeEnv, CODEX_HOME: codexHome }, platform)) !==
          normalize(inherited))
  )
  if (normalize(requested) !== normalize(inherited) || shellMismatch) {
    throw new Error(
      'Launch CODEX_HOME differs from Orca’s. Restart Orca with the requested CODEX_HOME.'
    )
  }
}

export function hasCustomCodexHomeOverrideForLaunch(
  launchEnv?: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  systemEnv?: NodeJS.ProcessEnv
): boolean {
  const homeEnv = launchHomeEnv(launchEnv, platform)
  // PowerShell profiles use USERPROFILE, which Windows supplies even without HOME.
  const home = getLaunchEnvValue(launchEnv, platform === 'win32' ? 'USERPROFILE' : 'HOME', platform)
  if (!home) {
    if (systemEnv) {
      assertMatchingCodexLaunchHome(launchEnv, platform, [], systemEnv)
    }
    return hasCustomCodexHomeOverride(homeEnv, platform)
  }
  const inherited = getLaunchEnvValue(launchEnv, 'CODEX_HOME', platform)
  // Windows panes may use either PowerShell edition or Git Bash.
  const shellCodexHomes =
    platform === 'win32'
      ? [
          ...readPowerShellProfileEnvValues('CODEX_HOME', home),
          readBashStartupEnvVar('CODEX_HOME', home, inherited)
        ]
      : [
          readShellStartupEnvVar(
            'CODEX_HOME',
            home,
            getLaunchEnvValue(launchEnv, 'SHELL', platform),
            getLaunchEnvValue(launchEnv, 'XDG_CONFIG_HOME', platform),
            inherited
          )
        ]
  assertMatchingCodexLaunchHome(launchEnv, platform, shellCodexHomes, systemEnv)
  return hasCustomCodexHomeOverride(homeEnv, platform)
}

type LaunchEnvKey =
  | 'CODEX_HOME'
  | 'ORCA_CODEX_HOME'
  | 'HOME'
  | 'USERPROFILE'
  | 'SHELL'
  | 'XDG_CONFIG_HOME'

function findOwnEnvKey(
  launchEnv: NodeJS.ProcessEnv,
  key: LaunchEnvKey,
  platform: NodeJS.Platform
): string | undefined {
  if (Object.hasOwn(launchEnv, key)) {
    return key
  }
  if (platform !== 'win32') {
    return undefined
  }
  const upper = key.toUpperCase()
  return Object.keys(launchEnv).find((candidate) => candidate.toUpperCase() === upper)
}

export function getLaunchEnvValue(
  launchEnv: NodeJS.ProcessEnv | undefined,
  key: LaunchEnvKey,
  platform: NodeJS.Platform
): string | undefined {
  if (launchEnv) {
    const matchedKey = findOwnEnvKey(launchEnv, key, platform)
    if (matchedKey !== undefined) {
      return launchEnv[matchedKey]
    }
  }
  return process.env[key]
}
