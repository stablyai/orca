import { homedir } from 'node:os'
import { win32 as pathWin32 } from 'node:path'
import { expandWindowsEnvironmentVariables } from '../../../../shared/shell/launch/windows-environment-expansion'
import {
  loadWindowsNativeRegistry,
  WINDOWS_REG_EXPAND_SZ,
  WINDOWS_REG_SZ
} from '../../../windows/windows-native-registry'
import type { WindowsPowerShellImplementation } from './powershell'

const VERSION_DIRECTORY = /^(\d+)(-preview)?$/i
const STORE_PACKAGE_DIRECTORY = /^Microsoft\.PowerShell(Preview)?_/i
const PREVIEW_PATH =
  /[\\/]\d+-preview[\\/]|[\\/]Microsoft\.PowerShellPreview_|[\\/]pwsh-preview\.exe$/i

export function isPreviewPwshPath(candidate: string): boolean {
  return PREVIEW_PATH.test(candidate)
}

/** Store alias reparse stubs may launch through execFile PATH lookup but fail ConPTY absolute CreateProcessW (5). */
export function isWindowsAppExecutionAliasPath(candidate: string): boolean {
  return /[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(pathWin32.normalize(candidate))
}

export function readWindowsEnv(
  envs: readonly NodeJS.ProcessEnv[],
  names: readonly string[]
): string | undefined {
  for (const env of envs) {
    for (const name of names) {
      const value = env[name]
      if (value) {
        return value
      }
    }
  }
  return undefined
}

/** Every PATH spelling in key order: a merged env object can hold both `PATH` and `Path`. */
function readWindowsPathValue(env: NodeJS.ProcessEnv): string {
  return Object.keys(env)
    .filter((name) => name.toLowerCase() === 'path')
    .map((name) => env[name])
    .filter((value): value is string => Boolean(value))
    .join(pathWin32.delimiter)
}

export function getPathExecutableCandidates(
  envs: readonly NodeJS.ProcessEnv[],
  executable: string
): string[] {
  const candidates: string[] = []
  for (const env of envs) {
    for (const rawPart of readWindowsPathValue(env).split(pathWin32.delimiter)) {
      const dir = rawPart.trim().replace(/^"|"$/g, '')
      // Relative PATH entries enable repo-local shell hijacking; accept only absolute directories.
      if (pathWin32.isAbsolute(dir)) {
        candidates.push(pathWin32.join(dir, executable))
      }
    }
  }
  return candidates
}

export type PwshInstallRoots = {
  programFiles: string[]
  perUser: string | undefined
  windowsApps: string | undefined
}

/** Directories whose listings name versioned and Store installs. */
export function getPwshInstallRoots(envs: readonly NodeJS.ProcessEnv[]): PwshInstallRoots {
  const programFiles = [
    ['ProgramW6432', 'PROGRAMW6432'],
    ['ProgramFiles', 'PROGRAMFILES'],
    ['ProgramFiles(x86)', 'PROGRAMFILES(X86)']
  ].flatMap((names) => {
    const root = readWindowsEnv(envs, names)
    return root ? [pathWin32.join(root, 'PowerShell')] : []
  })
  const localAppData = readWindowsEnv(envs, ['LOCALAPPDATA', 'LocalAppData'])
  return {
    programFiles: [...new Set(programFiles)],
    perUser: localAppData ? pathWin32.join(localAppData, 'Microsoft', 'PowerShell') : undefined,
    windowsApps: localAppData ? pathWin32.join(localAppData, 'Microsoft', 'WindowsApps') : undefined
  }
}

export function listPwshInstallRoots(roots: PwshInstallRoots): string[] {
  return [...roots.programFiles, roots.perUser, roots.windowsApps].filter((root): root is string =>
    Boolean(root)
  )
}

/** `<root>\<version>\pwsh.exe` across all roots, highest major first; ties keep root order. */
function versionedCandidates(
  roots: readonly string[],
  listDirectory: (dir: string) => readonly string[]
): string[] {
  const installs = roots.flatMap((root) =>
    listDirectory(root).flatMap((name) => {
      const match = VERSION_DIRECTORY.exec(name)
      return match
        ? [{ major: Number(match[1]), path: pathWin32.join(root, name, 'pwsh.exe') }]
        : []
    })
  )
  installs.sort((a, b) => b.major - a.major)
  return installs.map((install) => install.path)
}

function storeCandidates(
  windowsApps: string | undefined,
  listDirectory: (dir: string) => readonly string[]
): string[] {
  if (!windowsApps) {
    return []
  }
  const packageDirs = listDirectory(windowsApps).filter((name) =>
    STORE_PACKAGE_DIRECTORY.test(name)
  )
  return [
    pathWin32.join(windowsApps, 'pwsh.exe'),
    ...packageDirs.flatMap((name) => [
      pathWin32.join(windowsApps, name, 'pwsh.exe'),
      pathWin32.join(windowsApps, name, 'pwsh-preview.exe')
    ])
  ]
}

/**
 * pwsh.exe candidates, best first: Program Files (highest major), per-user MSI, PATH (terminal env
 * before this process's possibly stale one), App Paths, Store packages, dotnet tool, scoop; any
 * preview build only after every stable one.
 */
export function orderPwshCandidates(args: {
  envs: readonly NodeJS.ProcessEnv[]
  roots: PwshInstallRoots
  listDirectory: (dir: string) => readonly string[]
  appPaths: readonly string[]
}): string[] {
  const { envs, roots, listDirectory } = args
  const home = readWindowsEnv(envs, ['USERPROFILE', 'UserProfile']) ?? homedir()
  const expansionEnv: NodeJS.ProcessEnv = Object.assign({}, ...envs.toReversed())
  const appPaths = args.appPaths
    .map((value) => expandWindowsEnvironmentVariables(value.trim(), expansionEnv))
    .map((value) => value.replace(/^"|"$/g, ''))
    .filter((value) => pathWin32.isAbsolute(value))
  const ordered = [
    ...versionedCandidates(roots.programFiles, listDirectory),
    ...versionedCandidates(roots.perUser ? [roots.perUser] : [], listDirectory),
    ...getPathExecutableCandidates(envs, 'pwsh.exe'),
    ...appPaths,
    ...storeCandidates(roots.windowsApps, listDirectory),
    pathWin32.join(home, '.dotnet', 'tools', 'pwsh.exe'),
    pathWin32.join(home, 'scoop', 'apps', 'pwsh', 'current', 'pwsh.exe')
  ]
  const seen = new Set<string>()
  const unique = ordered
    .map((candidate) => pathWin32.normalize(candidate))
    .filter((candidate) => {
      const key = candidate.toLowerCase()
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
  return [
    ...unique.filter((candidate) => !PREVIEW_PATH.test(candidate)),
    ...unique.filter((candidate) => PREVIEW_PATH.test(candidate))
  ]
}

export type PowerShellFamily = 'pwsh.exe' | 'powershell.exe'

export type WindowsPowerShellResolveOptions = {
  /** The terminal's env; its PATH outranks this process's possibly stale one. */
  env?: NodeJS.ProcessEnv
  /** Returns true when the candidate path is a real, non-empty executable. */
  isRealExecutable?: (path: string) => boolean
  /** Resolves a Store App Execution Alias to its package executable. */
  resolveAppExecutionAlias?: (path: string) => string | null
  listDirectory?: (dir: string) => readonly string[]
  /** `App Paths\pwsh.exe` default values (HKLM, then HKCU). */
  readAppPaths?: () => readonly string[]
  platform?: NodeJS.Platform
}

const APP_PATHS_PWSH_KEY = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\pwsh.exe'

export function readAppPathValues(): string[] {
  let registry: ReturnType<typeof loadWindowsNativeRegistry>
  try {
    registry = loadWindowsNativeRegistry()
  } catch {
    return []
  }
  const values: string[] = []
  for (const root of [registry.HK.LM, registry.HK.CU]) {
    try {
      const entry = registry.getRegistryKey(root, APP_PATHS_PWSH_KEY)?.['']
      if (
        entry &&
        (entry.type === WINDOWS_REG_SZ || entry.type === WINDOWS_REG_EXPAND_SZ) &&
        typeof entry.value === 'string'
      ) {
        values.push(entry.value)
      }
    } catch {
      // An unreadable hive only removes this source.
    }
  }
  return values
}

export function getPwshSearchEnvs(options: WindowsPowerShellResolveOptions): NodeJS.ProcessEnv[] {
  const env = options.env ?? process.env
  return env === process.env ? [env] : [env, process.env]
}

/** ConPTY cannot launch the alias itself; its real package target preserves the requested pwsh. */
export function isLaunchablePwshTarget(candidate: string, target: string | null): target is string {
  if (!target) {
    return false
  }
  return (
    target === candidate ||
    (pathWin32.isAbsolute(target) &&
      pathWin32.basename(target).toLowerCase() === 'pwsh.exe' &&
      !isWindowsAppExecutionAliasPath(target))
  )
}

export function getWindowsPowerShellPath(env: NodeJS.ProcessEnv): string {
  const systemRoot = readWindowsEnv([env], ['SystemRoot', 'WINDIR', 'windir']) || 'C:\\Windows'
  return pathWin32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

export function powerShellFamilyOf(shell: string | undefined): PowerShellFamily | null {
  const basename = pathWin32.basename(shell?.trim() ?? '').toLowerCase()
  if (basename === 'pwsh' || basename === 'pwsh.exe') {
    return 'pwsh.exe'
  }
  return basename === 'powershell' || basename === 'powershell.exe' ? 'powershell.exe' : null
}

/** A pwsh shell wins over the implementation setting; for powershell.exe, Auto means pwsh if found. */
export function prefersPwsh(
  family: PowerShellFamily,
  implementation: WindowsPowerShellImplementation | undefined
): boolean {
  return family === 'pwsh.exe' || implementation !== 'powershell.exe'
}
