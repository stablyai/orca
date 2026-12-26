import { readFile, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'

const MAX_SHIM_BYTES = 64 * 1024
const STANDARD_DSH_DESKTOP_PATH =
  /\/DeepSeek Harness(?:\.app\/Contents)?\/Resources\/runtime\/cli\//i
const STANDARD_DSH_APP_DIR = /^(.*)\/(Resources)\/runtime\/cli\//i
const CUSTOM_DSH_RUNTIME_CLI = /^(.*)\/(resources)\/runtime\/cli\/.+$/i
const DSH_APP_ASAR_ENTRY =
  /^(.+)\/(resources)\/app\.asar\/(?:dsh\/)?node_modules\/@deepseek-ai\/dsh\/[^/]+(?:\/[^/]+)*\.[cm]?js$/i

const ECHO_OFF = /^@echo off$/i
const SET_ELECTRON_RUN_AS_NODE = /^set (?:"ELECTRON_RUN_AS_NODE=1"|ELECTRON_RUN_AS_NODE=1)$/i
const LAUNCH_LINE = /^"([^"\r\n]+)"\s+"([^"\r\n]+)"\s+%\*$/
const UNSAFE_PATH = /[%^&|<>"\r\n]/

type PathKind = 'win32' | 'posix'

export type ParsedDshDesktopCmdShim = {
  exePath: string
  scriptPath: string
  appDir: string
  resourcesDir: string
}

export type DshDesktopInstall = {
  appDir: string
  versionStampPaths: readonly string[]
}

function classifyAbsolutePath(value: string): PathKind | null {
  if (UNSAFE_PATH.test(value) || value.split(/[\\/]/).includes('..')) {
    return null
  }
  if (/^[A-Za-z]:[\\/]/.test(value)) {
    return value.slice(2).includes(':') ? null : 'win32'
  }
  if (value.startsWith('/')) {
    return value.includes(':') ? null : 'posix'
  }
  return null
}

function stripTrailingSeparators(value: string, kind: PathKind): string {
  const minLength = kind === 'win32' ? 3 : 1
  let end = value.length
  while (end > minLength && (value[end - 1] === '/' || value[end - 1] === '\\')) {
    end -= 1
  }
  return value.slice(0, end)
}

function canonicalDirKey(value: string, kind: PathKind): string {
  const path = kind === 'win32' ? win32 : posix
  const normalized = stripTrailingSeparators(path.normalize(value), kind)
  return kind === 'win32' ? normalized.toLowerCase() : normalized
}

function joinAppPath(appDir: string, ...segments: string[]): string {
  const path = /^[A-Za-z]:[\\/]/.test(appDir) ? win32 : posix
  return path.join(appDir, ...segments)
}

export function isStandardDshDesktopAppPath(realPath: string): boolean {
  return STANDARD_DSH_DESKTOP_PATH.test(realPath.replaceAll('\\', '/'))
}

/** Parses only DSH Desktop's exact ELECTRON_RUN_AS_NODE launcher shim with matching app dir. */
export function parseDshDesktopCmdShim(contents: string): ParsedDshDesktopCmdShim | null {
  const lines = contents
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length !== 3) {
    return null
  }
  if (!ECHO_OFF.test(lines[0]!) || !SET_ELECTRON_RUN_AS_NODE.test(lines[1]!)) {
    return null
  }
  const launch = LAUNCH_LINE.exec(lines[2]!)
  if (!launch) {
    return null
  }
  const exePath = launch[1]!
  const scriptPath = launch[2]!
  const exeKind = classifyAbsolutePath(exePath)
  const scriptKind = classifyAbsolutePath(scriptPath)
  if (!exeKind || exeKind !== scriptKind) {
    return null
  }
  const path = exeKind === 'win32' ? win32 : posix
  if (path.basename(exePath).toLowerCase() !== 'deepseek harness.exe') {
    return null
  }
  const scriptMatch = DSH_APP_ASAR_ENTRY.exec(scriptPath.replaceAll('\\', '/'))
  if (!scriptMatch) {
    return null
  }
  const exeDir = path.dirname(exePath)
  const scriptAppDir = scriptMatch[1]!
  if (canonicalDirKey(exeDir, exeKind) !== canonicalDirKey(scriptAppDir, exeKind)) {
    return null
  }
  return {
    exePath,
    scriptPath,
    appDir: exeDir,
    resourcesDir: scriptMatch[2]!
  }
}

async function isRegularFile(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isFile(),
    () => false
  )
}

function windowsStampPaths(appDir: string, resourcesDir: string, exePath?: string) {
  return [
    exePath ?? joinAppPath(appDir, 'DeepSeek Harness.exe'),
    joinAppPath(appDir, resourcesDir, 'app-update.yml'),
    joinAppPath(appDir, resourcesDir, 'app.asar')
  ]
}

async function verifyWindowsDesktopApp(
  appDir: string,
  resourcesDir: string,
  exePath?: string
): Promise<DshDesktopInstall | null> {
  const versionStampPaths = windowsStampPaths(appDir, resourcesDir, exePath)
  const [hasExe, hasUpdateYml, hasAsar] = await Promise.all(versionStampPaths.map(isRegularFile))
  return hasExe && (hasUpdateYml || hasAsar) ? { appDir, versionStampPaths } : null
}

/** Identifies a DSH Desktop install and the files whose stats change on desktop upgrades. */
export async function resolveDshDesktopInstall(
  realPath: string
): Promise<DshDesktopInstall | null> {
  const normalized = realPath.replaceAll('\\', '/')
  if (isStandardDshDesktopAppPath(normalized)) {
    const match = STANDARD_DSH_APP_DIR.exec(normalized)
    if (!match) {
      return null
    }
    const appDir = realPath.slice(0, match[1]!.length)
    const resourcesDir = match[2]!
    const versionStampPaths = /\/Contents$/i.test(match[1]!)
      ? [
          joinAppPath(appDir, 'MacOS', 'DeepSeek Harness'),
          joinAppPath(appDir, resourcesDir, 'app-update.yml'),
          joinAppPath(appDir, resourcesDir, 'app.asar')
        ]
      : windowsStampPaths(appDir, resourcesDir)
    return { appDir, versionStampPaths }
  }
  const runtimeMatch = CUSTOM_DSH_RUNTIME_CLI.exec(normalized)
  if (runtimeMatch) {
    return verifyWindowsDesktopApp(realPath.slice(0, runtimeMatch[1]!.length), runtimeMatch[2]!)
  }
  const asarMatch = DSH_APP_ASAR_ENTRY.exec(normalized)
  if (asarMatch) {
    return verifyWindowsDesktopApp(realPath.slice(0, asarMatch[1]!.length), asarMatch[2]!)
  }
  if (!/\.(?:cmd|bat)$/i.test(realPath)) {
    return null
  }
  const info = await stat(realPath).catch(() => null)
  if (!info?.isFile() || info.size > MAX_SHIM_BYTES) {
    return null
  }
  const contents = await readFile(realPath, 'utf8').catch(() => null)
  const parsed = contents === null ? null : parseDshDesktopCmdShim(contents)
  return parsed ? verifyWindowsDesktopApp(parsed.appDir, parsed.resourcesDir, parsed.exePath) : null
}
