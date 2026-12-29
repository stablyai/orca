import { access, open, readFile } from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve as resolvePath, win32 } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  resolveStructuredAgentCommandAsync,
  type StructuredAgentCommandSettings
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { readWindowsDiscoveryPath } from '../../../pty/environment/windows-app-path'
import { asJsonRecord } from '../../app-server/zcode-json-record'

export type ZcodeRuntimeKind = 'desktop-bundle' | 'standalone-cli'

export type ResolvedZcodeRuntime = {
  kind: ZcodeRuntimeKind
  command: string
  prefixArgs: string[]
  bundlePath?: string
  appVersion?: string
  extraEnv?: Record<string, string>
}

const MIN_NODE_MAJOR = 22
const WINDOWS_UNINSTALL_VALUE_PATTERN =
  /^\s*(InstallLocation|DisplayIcon|UninstallString)\s+REG_\w+\s+(.+?)\s*$/iu
const WINDOWS_ICON_INDEX_PATTERN = /\s*,\s*[+-]?\d+$/u
const node22Cache = new Map<string, Promise<boolean>>()
let windowsInstallDirCache: Promise<string[]> | null = null

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

function normalizeWindowsDir(rawPath: string): string | null {
  const trimmed = rawPath.trim()
  if (!trimmed || !win32.isAbsolute(trimmed)) {
    return null
  }
  const normalized = win32.normalize(trimmed)
  const { root } = win32.parse(normalized)
  if (root.length <= 1) {
    return null
  }
  return normalized === root ? normalized : normalized.replace(/[\\/]+$/u, '')
}

function parseWindowsDisplayIconDir(rawValue: string): string | null {
  const unquoted = stripOuterQuotes(rawValue.replace(WINDOWS_ICON_INDEX_PATTERN, '').trim())
  const iconPath = unquoted.replace(WINDOWS_ICON_INDEX_PATTERN, '').trim()
  if (!iconPath || /[\\/]$/u.test(iconPath)) {
    return null
  }
  const normalized = normalizeWindowsDir(iconPath)
  if (!normalized || normalized === win32.parse(normalized).root) {
    return null
  }
  return normalizeWindowsDir(win32.dirname(normalized))
}

function parseWindowsUninstallStringDir(rawValue: string): string | null {
  const trimmed = rawValue.trim()
  const match = /^"([^"]+)"/u.exec(trimmed) ?? /^(.+?\.exe)(?:\s+[/-]|$)/iu.exec(trimmed)
  const exePath = match?.[1]?.trim()
  if (!exePath || !/\.exe$/iu.test(exePath)) {
    return null
  }
  const normalized = normalizeWindowsDir(exePath)
  if (!normalized || win32.basename(normalized).toLowerCase() === 'msiexec.exe') {
    return null
  }
  return normalizeWindowsDir(win32.dirname(normalized))
}

export function parseWindowsUninstallZcodeDirs(stdout: string): string[] {
  const installDirs: string[] = []
  const iconDirs: string[] = []
  const uninstallDirs: string[] = []

  for (const line of stdout.split(/\r?\n/u)) {
    const match = WINDOWS_UNINSTALL_VALUE_PATTERN.exec(line)
    if (!match?.[1] || !match[2]) {
      continue
    }
    const key = match[1].toLowerCase()
    const rawValue = match[2]
    if (key === 'installlocation') {
      const dir = normalizeWindowsDir(stripOuterQuotes(rawValue))
      if (dir) {
        installDirs.push(dir)
      }
    } else if (key === 'displayicon') {
      const dir = parseWindowsDisplayIconDir(rawValue)
      if (dir) {
        iconDirs.push(dir)
      }
    } else {
      const dir = parseWindowsUninstallStringDir(rawValue)
      if (dir) {
        uninstallDirs.push(dir)
      }
    }
  }

  const dirs: string[] = []
  const seen = new Set<string>()
  for (const dir of [...installDirs, ...iconDirs, ...uninstallDirs]) {
    const dedupeKey = dir.toLowerCase()
    if (seen.has(dedupeKey)) {
      continue
    }
    seen.add(dedupeKey)
    dirs.push(dir)
  }
  return dirs
}

async function discoverWindowsUninstallZcodeDirs(): Promise<string[]> {
  if (platform() !== 'win32') {
    return []
  }
  if (!windowsInstallDirCache) {
    windowsInstallDirCache = (async () => {
      const dirs: string[] = []
      const seen = new Set<string>()
      const keys = [
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
        'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
        'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
      ]
      for (const root of keys) {
        try {
          const result = await runProcess({
            program: 'reg.exe',
            args: ['query', root, '/s', '/f', 'ZCode', '/d'],
            timeoutMs: 3_000
          })
          if (result.code !== 0 || !result.stdout) {
            continue
          }
          for (const dir of parseWindowsUninstallZcodeDirs(result.stdout)) {
            const dedupeKey = dir.toLowerCase()
            if (seen.has(dedupeKey)) {
              continue
            }
            seen.add(dedupeKey)
            dirs.push(dir)
          }
        } catch {
          // Registry lookup is best-effort for non-default Windows drives.
        }
      }
      return dirs
    })()
  }
  return windowsInstallDirCache
}

async function bundledRuntimeCandidates(): Promise<string[]> {
  const home = homedir()
  if (platform() === 'darwin') {
    return [
      '/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs',
      join(home, 'Applications', 'ZCode.app', 'Contents', 'Resources', 'glm', 'zcode.cjs')
    ]
  }
  if (platform() === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    const regDirs = await discoverWindowsUninstallZcodeDirs()
    const defaults = [
      join(localAppData, 'Programs', 'ZCode'),
      join(process.env.ProgramFiles ?? 'C:\\Program Files', 'ZCode')
    ]
    return [...new Set([...defaults, ...regDirs])].map((dir) =>
      join(dir, 'resources', 'glm', 'zcode.cjs')
    )
  }
  return ['/opt/ZCode/resources/glm/zcode.cjs', '/usr/share/zcode/resources/glm/zcode.cjs']
}

async function findBundledZcodeRuntime(): Promise<string | null> {
  for (const candidate of await bundledRuntimeCandidates()) {
    if (await fileExists(candidate)) {
      return candidate
    }
  }
  return null
}

/** Read package.json#version from an Electron app.asar header without unpacking. */
async function readAsarPackageVersion(asarPath: string): Promise<string | null> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(asarPath, 'r')
    const prefix = Buffer.alloc(16)
    const prefixRead = await handle.read(prefix, 0, 16, 0)
    if (prefixRead.bytesRead < 16) {
      return null
    }
    const headerPickleSize = prefix.readUInt32LE(4)
    const headerStringSize = prefix.readUInt32LE(12)
    if (headerStringSize <= 0 || headerStringSize > 16 * 1024 * 1024) {
      return null
    }
    const headerBuffer = Buffer.alloc(headerStringSize)
    const dataStart = 8 + headerPickleSize
    const headerRead = await handle.read(headerBuffer, 0, headerStringSize, 16)
    if (headerRead.bytesRead < headerStringSize) {
      return null
    }
    const meta = asJsonRecord(JSON.parse(headerBuffer.toString('utf8')))
    const files = asJsonRecord(meta?.files)
    const entry = asJsonRecord(files?.['package.json'])
    const size = typeof entry?.size === 'number' ? entry.size : 0
    const offset = Number(entry?.offset)
    if (!(size > 0 && size <= 1024 * 1024) || !Number.isFinite(offset)) {
      return null
    }
    const pkgBuf = Buffer.alloc(size)
    const pkgRead = await handle.read(pkgBuf, 0, size, dataStart + offset)
    if (pkgRead.bytesRead < size) {
      return null
    }
    const pkg = asJsonRecord(JSON.parse(pkgBuf.toString('utf8')))
    return typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : null
  } catch {
    return null
  } finally {
    if (handle) {
      await handle.close().catch(() => {})
    }
  }
}

export async function readBundledZcodeAppVersion(runtimePath: string): Promise<string | null> {
  const dir = dirname(runtimePath)
  if (platform() === 'darwin') {
    for (const plist of [join(dir, '..', '..', 'Info.plist'), join(dir, '..', 'Info.plist')]) {
      try {
        const match = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/u.exec(
          await readFile(plist, 'utf8')
        )
        const version = match?.[1]?.trim()
        if (version) {
          return version
        }
      } catch {
        // try next candidate
      }
    }
  }
  for (const asar of [join(dir, '..', 'app.asar'), join(dir, '..', '..', 'app.asar')]) {
    const version = await readAsarPackageVersion(asar)
    if (version) {
      return version
    }
  }
  return null
}

async function findBundledElectronExecutable(bundlePath: string): Promise<string | null> {
  const resourcesDir = dirname(dirname(bundlePath))
  if (platform() === 'darwin') {
    const macExe = join(dirname(resourcesDir), 'MacOS', 'ZCode')
    return (await fileExists(macExe)) ? macExe : null
  }
  const appRoot = dirname(resourcesDir)
  const exe = platform() === 'win32' ? join(appRoot, 'ZCode.exe') : join(appRoot, 'zcode')
  return (await fileExists(exe)) ? exe : null
}

async function isNode22OrNewer(nodeBin: string): Promise<boolean> {
  const cached = node22Cache.get(nodeBin)
  if (cached) {
    return cached
  }
  const probe = runProcess({ program: nodeBin, args: ['-v'], timeoutMs: 3_000 })
    .then((result) => {
      const match = /^v(\d+)\./u.exec((result.stdout ?? '').trim())
      const ok = result.code === 0 && match !== null && Number(match[1]) >= MIN_NODE_MAJOR
      if (!ok) {
        node22Cache.delete(nodeBin)
      }
      return ok
    })
    .catch(() => {
      node22Cache.delete(nodeBin)
      return false
    })
  node22Cache.set(nodeBin, probe)
  return probe
}

async function findNode22Executable(env: Readonly<Record<string, string>>): Promise<string | null> {
  const explicit = env.ZCODE_NODE?.trim()
  if (explicit && (await isNode22OrNewer(explicit))) {
    return explicit
  }
  const pathEnv = readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? ''
  const names = platform() === 'win32' ? ['node.exe', 'node.cmd'] : ['node']
  const seen = new Set<string>()
  for (const dir of pathEnv.split(delimiter)) {
    const trimmed = dir.trim()
    if (!trimmed) {
      continue
    }
    for (const name of names) {
      const candidate = resolvePath(trimmed, name)
      if (seen.has(candidate)) {
        continue
      }
      seen.add(candidate)
      if ((await fileExists(candidate)) && (await isNode22OrNewer(candidate))) {
        return candidate
      }
    }
  }
  return null
}

/** The ZCode program itself: a command override may put flags or a runner before it. */
export function zcodeRuntimeEntry(runtime: ResolvedZcodeRuntime): string {
  return (
    runtime.bundlePath ??
    runtime.prefixArgs.find((arg) => isAbsolute(arg) && /[/\\]zcode\.[cm]?js$/iu.test(arg)) ??
    runtime.command
  )
}

export async function resolveZcodeCli(
  env: Readonly<Record<string, string>>,
  commandSettings: StructuredAgentCommandSettings = {}
): Promise<ResolvedZcodeRuntime> {
  const homePath = env.HOME ?? env.USERPROFILE
  const pathEnv = readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path ?? null
  const { command, prefixArgs } = await resolveStructuredAgentCommandAsync(
    'zcode',
    commandSettings,
    {
      pathEnv,
      ...(homePath ? { homePath } : {})
    }
  )
  return { kind: 'standalone-cli', command, prefixArgs }
}

/** Explicit user command overrides bundle discovery; otherwise prefer Desktop bundle, then CLI on PATH. */
export async function resolveZcodeRuntime(
  env: Readonly<Record<string, string>>,
  commandSettings: StructuredAgentCommandSettings = {}
): Promise<ResolvedZcodeRuntime> {
  if (commandSettings.agentCmdOverrides?.zcode?.trim()) {
    return resolveZcodeCli(env, commandSettings)
  }

  const bundlePath = await findBundledZcodeRuntime()
  if (bundlePath) {
    const appVersion = (await readBundledZcodeAppVersion(bundlePath)) ?? undefined
    const bytecodeLoader = join(dirname(bundlePath), 'zcode.bytecode.cjs')
    const electronExe = await findBundledElectronExecutable(bundlePath)
    if (electronExe && (await fileExists(bytecodeLoader))) {
      return {
        kind: 'desktop-bundle',
        command: electronExe,
        prefixArgs: [bundlePath],
        bundlePath,
        appVersion,
        extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
      }
    }
    const nodeBin = await findNode22Executable(env)
    if (nodeBin) {
      return {
        kind: 'desktop-bundle',
        command: nodeBin,
        prefixArgs: [bundlePath],
        bundlePath,
        appVersion
      }
    }
    if (electronExe) {
      return {
        kind: 'desktop-bundle',
        command: electronExe,
        prefixArgs: [bundlePath],
        bundlePath,
        appVersion,
        extraEnv: { ELECTRON_RUN_AS_NODE: '1' }
      }
    }
  }

  return resolveZcodeCli(env, commandSettings)
}
