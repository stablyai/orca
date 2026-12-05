import { homedir } from 'node:os'
import * as path from 'node:path'

function gitHomeDirectories(env: NodeJS.ProcessEnv, windows: boolean) {
  const paths = windows ? path.win32 : path.posix
  const windowsHome =
    windows && env.HOMEDRIVE && env.HOMEPATH ? paths.join(env.HOMEDRIVE, env.HOMEPATH) : undefined
  const home = env.HOME || windowsHome || homedir()
  return {
    home,
    xdgConfigHome: env.XDG_CONFIG_HOME || paths.join(home, '.config'),
    appData: windows && !env.XDG_CONFIG_HOME ? env.APPDATA || undefined : undefined
  }
}

function gitNoSystem(value: string | undefined): boolean | null {
  const setting = (value ?? '').toLowerCase()
  if (['', 'false', 'no', 'off'].includes(setting)) {
    return false
  }
  if (['true', 'yes', 'on'].includes(setting)) {
    return true
  }
  // Git also accepts signed integers in decimal, octal or hex, with optional k/m/g units.
  const digits = /^\s*[+-]?(0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)[kmg]?$/.exec(setting)?.[1]
  return digits === undefined ? null : !/^(?:0x)?0+$/.test(digits)
}

export function isAbsoluteConfigPath(file: string, windows: boolean): boolean {
  return windows
    ? path.win32.isAbsolute(file) && path.win32.parse(file).root.length > 1
    : path.posix.isAbsolute(file)
}

function windowsPathDependsOnCwd(searchPath: string): boolean {
  // Single quotes are literal in Windows PATH, so treat entries containing them conservatively.
  if (searchPath.includes("'")) {
    return true
  }
  let start = 0
  while (start < searchPath.length) {
    const quoted = searchPath[start] === '"'
    const close = quoted ? searchPath.indexOf('"', start + 1) : start
    if (close === -1) {
      return true
    }
    const separator = searchPath.indexOf(';', close)
    const end = separator === -1 ? searchPath.length : separator
    if (
      quoted
        ? close !== end - 1 || !isAbsoluteConfigPath(searchPath.slice(start + 1, close), true)
        : end !== start && !isAbsoluteConfigPath(searchPath.slice(start, end), true)
    ) {
      return true
    }
    start = end + 1
  }
  return false
}

export function readGitConfigEnvironment(
  worktreePath: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
) {
  // These can change repository discovery or supply values with no file to stamp.
  if (
    env.GIT_CONFIG !== undefined ||
    env.GIT_CONFIG_PARAMETERS !== undefined ||
    (env.GIT_CONFIG_COUNT !== undefined && env.GIT_CONFIG_COUNT !== '0') ||
    env.GIT_DIR !== undefined ||
    env.GIT_COMMON_DIR !== undefined ||
    env.GIT_WORK_TREE !== undefined
  ) {
    return null
  }
  const noSystem = gitNoSystem(env.GIT_CONFIG_NOSYSTEM)
  const windows = platform === 'win32'
  const paths = windows ? path.win32 : path.posix
  const { home, xdgConfigHome, appData } = gitHomeDirectories(env, windows)
  const programData = windows ? env.PROGRAMDATA || undefined : undefined
  if (
    noSystem === null ||
    env.HOME === '' ||
    !isAbsoluteConfigPath(home, windows) ||
    !isAbsoluteConfigPath(xdgConfigHome, windows) ||
    (appData !== undefined && !isAbsoluteConfigPath(appData, windows)) ||
    (programData !== undefined && !isAbsoluteConfigPath(programData, windows))
  ) {
    return null
  }
  const searchPath = windows ? (env.Path ?? env.PATH) : env.PATH
  // Default Windows lookup scopes executable identity and discovery by worktree, so linked worktrees need separate cold reads.
  // The assumption that libuv honors this opt-out remains unverified on native Windows.
  const windowsSearchesCwd = windows && !env.NoDefaultCurrentDirectoryInExePath
  const cwdDependentGit =
    windowsSearchesCwd ||
    (searchPath !== undefined &&
      (windows
        ? windowsPathDependsOnCwd(searchPath)
        : searchPath.split(':').some((dir) => !path.posix.isAbsolute(dir))))
  const executableKey = JSON.stringify([
    'host',
    platform,
    searchPath,
    env.PATHEXT,
    windowsSearchesCwd,
    platform === 'darwin' ? env.DEVELOPER_DIR : undefined,
    cwdDependentGit ? worktreePath : null
  ])
  const globalOverride = env.GIT_CONFIG_GLOBAL
  const systemOverride = env.GIT_CONFIG_SYSTEM
  const relativeOverride =
    (globalOverride && !isAbsoluteConfigPath(globalOverride, windows)) ||
    (systemOverride && !isAbsoluteConfigPath(systemOverride, windows))
  return {
    home,
    xdgConfigHome,
    appData,
    key: JSON.stringify([
      executableKey,
      env.HOME,
      home,
      xdgConfigHome,
      appData,
      programData,
      env.GIT_CONFIG_NOSYSTEM,
      globalOverride,
      systemOverride,
      relativeOverride ? worktreePath : null
    ]),
    executableKey,
    allowRepoSharing: !cwdDependentGit && !relativeOverride,
    discoverSystemFiles: !noSystem && systemOverride === undefined,
    systemFiles:
      noSystem || systemOverride === ''
        ? []
        : systemOverride === undefined
          ? programData
            ? [paths.join(programData, 'Git', 'config')]
            : []
          : [paths.resolve(worktreePath, systemOverride)],
    globalFiles:
      globalOverride === undefined
        ? [
            paths.join(home, '.gitconfig'),
            paths.join(xdgConfigHome, 'git', 'config'),
            ...(appData ? [paths.join(appData, 'Git', 'config')] : [])
          ]
        : globalOverride === ''
          ? []
          : [paths.resolve(worktreePath, globalOverride)]
  }
}

export type GitConfigEnvironment = NonNullable<ReturnType<typeof readGitConfigEnvironment>>
