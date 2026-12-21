import { randomUUID } from 'node:crypto'
import * as fsPromises from 'node:fs/promises'
import { basename, dirname, join, posix, resolve } from 'node:path'
import { openCodeTuiPluginDirName } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import {
  editOpenCodeTuiConfigText,
  InvalidOpenCodeTuiConfigError
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-config-registration'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import { isSafeDescendCandidate } from '../../pty/scrollback/overlay-mirror'
import {
  BASH_LOGIN_FILES,
  FISH_CONFIG_FILE,
  FISH_SNIPPET_DIR,
  FISH_SNIPPET_SUFFIX,
  parseAssignedValue,
  ZSH_AFTER_ENV_FILES,
  ZSH_ENV_FILE,
  type StartupFileSyntax
} from '../../pty/shell-startup/shell-startup-env'
import type { PluginAgentHookWriteOutcome } from './plugin-agent-hook-install'

export type AsyncPluginFs = typeof fsPromises
export const DEFAULT_ASYNC_PLUGIN_FS: AsyncPluginFs = fsPromises

const isEnoent = (e: unknown): boolean => e instanceof Error && 'code' in e && e.code === 'ENOENT'

export async function writeAtomicFileAsync(
  targetPath: string,
  content: string,
  fs: AsyncPluginFs = DEFAULT_ASYNC_PLUGIN_FS
): Promise<void> {
  const dir = dirname(targetPath)
  await fs.mkdir(dir, { recursive: true })
  const mode = await fs.stat(targetPath).then(
    (s) => s.mode & 0o777,
    () => undefined
  )
  const tmpPath = join(dir, `.${basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await fs.writeFile(tmpPath, content, { encoding: 'utf8', mode })
    if (mode !== undefined) {
      await fs.chmod(tmpPath, mode)
    }
    await (fs.rename === fsPromises.rename
      ? renameFileWithWindowsRetryAsync(tmpPath, targetPath)
      : fs.rename(tmpPath, targetPath))
  } finally {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined)
  }
}

async function resolveCanonicalWritePathAsync(
  pluginPath: string,
  fs: AsyncPluginFs
): Promise<string> {
  const isLink = await fs.lstat(pluginPath).then(
    (s) => s.isSymbolicLink(),
    (e) => (isEnoent(e) ? false : Promise.reject(e))
  )
  if (!isLink) {
    return pluginPath
  }
  const real = await fs.realpath(pluginPath).catch((e) => (isEnoent(e) ? null : Promise.reject(e)))
  if (real !== null) {
    return real
  }
  const visited = new Set([pluginPath])
  let cur = pluginPath
  for (let i = 0; i < 40; i++) {
    const link = await fs.readlink(cur).catch((e) => (isEnoent(e) ? null : Promise.reject(e)))
    if (link === null) {
      return cur
    }
    cur = resolve(dirname(cur), link)
    if (visited.has(cur)) {
      throw new Error(`Symbolic link loop resolving "${pluginPath}"`)
    }
    visited.add(cur)
    const nextIsLink = await fs.lstat(cur).then(
      (s) => s.isSymbolicLink(),
      (e) => (isEnoent(e) ? false : Promise.reject(e))
    )
    if (!nextIsLink) {
      return cur
    }
  }
  throw new Error(`Too many levels of symbolic links resolving "${pluginPath}"`)
}

async function writeIfChangedAsync(
  pluginPath: string,
  source: string,
  ownership: 'canonical' | 'overlay',
  fs: AsyncPluginFs
): Promise<void> {
  try {
    if (ownership !== 'overlay' || (await fs.lstat(pluginPath)).isFile()) {
      const existing = await fs.readFile(pluginPath)
      const buf = Buffer.isBuffer(existing) ? existing : Buffer.from(existing, 'utf8')
      if (buf.equals(Buffer.from(source, 'utf8'))) {
        return
      }
    }
  } catch {
    // Missing or unreadable target; write fresh.
  }
  const target =
    ownership === 'canonical' ? await resolveCanonicalWritePathAsync(pluginPath, fs) : pluginPath
  await writeAtomicFileAsync(target, source, fs)
}

async function registerOpenCodeTuiAsync(
  configDir: string,
  entry: string,
  ownership: 'canonical' | 'overlay',
  fs: AsyncPluginFs
): Promise<void> {
  let configPath = join(configDir, 'tui.json')
  let raw = '{}\n'
  let existed = false
  for (const name of ['tui.jsonc', 'tui.json']) {
    const candidate = join(configDir, name)
    const content = await fs
      .readFile(candidate, 'utf8')
      .catch((e) => (isEnoent(e) ? null : Promise.reject(e)))
    if (content !== null) {
      raw = content
      configPath = candidate
      existed = true
      break
    }
  }
  const sourceDir = existed ? dirname(await fs.realpath(configPath)) : configDir
  const next = editOpenCodeTuiConfigText(raw, sourceDir, entry, ownership)
  if (next !== null) {
    await writeIfChangedAsync(configPath, next, ownership, fs)
  }
}

export async function installOpenCodeStatusFilesAsync(options: {
  agent: 'opencode' | 'opencode2'
  existingConfigDir?: string
  defaultConfigDir: string
  sharedConfigDir: string
  overlayRoot: string
  getOverlayDir: (sourceConfigDir: string) => string
  referenceOverlay: (overlayDir: string) => void
  pluginFileName: string
  source: string
  installsTuiPlugin: boolean
  tuiOnlyDirectory?: string
  fs?: AsyncPluginFs
}): Promise<PluginAgentHookWriteOutcome> {
  const { agent, existingConfigDir, source, pluginFileName, tuiOnlyDirectory } = options
  const fs = options.fs ?? DEFAULT_ASYNC_PLUGIN_FS
  const canonical = !existingConfigDir || existingConfigDir === options.sharedConfigDir
  const ownership = canonical ? 'canonical' : 'overlay'
  try {
    let configDir = options.defaultConfigDir
    if (!canonical) {
      if (!tuiOnlyDirectory) {
        await fs.stat(existingConfigDir)
      }
      configDir = options.getOverlayDir(existingConfigDir)
      for (const dir of [options.overlayRoot, configDir, join(configDir, 'plugins')]) {
        await fs.mkdir(dir, { recursive: true })
        if (!isSafeDescendCandidate(await fs.lstat(dir))) {
          return { agent, state: 'failed', detail: 'Unsafe overlay directory' }
        }
      }
    }
    const pluginsDir = join(configDir, 'plugins')
    await fs.mkdir(pluginsDir, { recursive: true })
    const writeTui = async (dirName: string): Promise<string> => {
      const entry = join(pluginsDir, dirName, 'tui.js')
      const isDerived =
        source.includes('const ORCA_STATUS_AGENT = "opencode";') &&
        source.includes('async function setupLegacyOpenCodeTui(')
      const tuiSource = isDerived
        ? `${source.replace(/^export default /m, 'const orcaServerPlugin = ')}\nconst { server: _orcaServerOnly, ...orcaTuiPlugin } = orcaServerPlugin;\nexport default { id: ${JSON.stringify(dirName.replace(/-tui$/, ''))}, setup: setupOpenCode2Status, ...orcaTuiPlugin, tui: setupLegacyOpenCodeTui };\n`
        : source
      await writeIfChangedAsync(entry, tuiSource, ownership, fs)
      if (isDerived) {
        await registerOpenCodeTuiAsync(configDir, entry, ownership, fs).catch((e) => {
          if (!(e instanceof InvalidOpenCodeTuiConfigError)) {
            throw e
          }
          console.warn('[OpenCode] Failed to register TUI status plugin:', entry, e)
        })
      }
      return entry
    }
    const targetPath = tuiOnlyDirectory
      ? await writeTui(tuiOnlyDirectory)
      : (options.installsTuiPlugin && (await writeTui(openCodeTuiPluginDirName(pluginFileName))),
        await writeIfChangedAsync(join(pluginsDir, pluginFileName), source, ownership, fs),
        join(pluginsDir, pluginFileName))
    if (!canonical) {
      options.referenceOverlay(configDir)
    }
    return { agent, state: 'installed', targetPath }
  } catch (e) {
    return { agent, state: 'failed', detail: e instanceof Error ? e.message : String(e) }
  }
}

export async function readShellStartupEnvVarAsync(
  name: string,
  env: Record<string, string | undefined>,
  fs: AsyncPluginFs
): Promise<string | undefined> {
  const home = env.HOME
  if (process.platform === 'win32' || !home || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return undefined
  }
  const shellName = posix.basename(env.SHELL || '/bin/zsh').toLowerCase()
  const syntax: StartupFileSyntax = shellName === 'fish' ? 'fish-set' : 'export'
  let paths: string[] = []
  if (shellName === 'zsh') {
    const zshEnvPath = posix.join(home, ZSH_ENV_FILE)
    const zshEnv = await fs.readFile(zshEnvPath, 'utf8').catch(() => null)
    const zshDir = zshEnv
      ? (parseAssignedValue(zshEnv, 'ZDOTDIR', home, 'parameter') ?? home)
      : home
    paths = [zshEnvPath, ...ZSH_AFTER_ENV_FILES.map((file) => posix.join(zshDir, file))]
  } else if (shellName === 'bash') {
    paths = BASH_LOGIN_FILES.map((file) => posix.join(home, file))
  } else if (shellName === 'fish') {
    const fishDir = posix.join(env.XDG_CONFIG_HOME?.trim() || posix.join(home, '.config'), 'fish')
    const entries = await fs
      .readdir(posix.join(fishDir, FISH_SNIPPET_DIR))
      .catch(() => [] as string[])
    paths = [
      ...entries
        .filter((e) => e.endsWith(FISH_SNIPPET_SUFFIX))
        .sort()
        .map((e) => posix.join(fishDir, FISH_SNIPPET_DIR, e)),
      posix.join(fishDir, FISH_CONFIG_FILE)
    ]
  }
  let value: string | undefined
  for (const filePath of paths) {
    const content = await fs.readFile(filePath, 'utf8').catch(() => null)
    if (content !== null) {
      value = parseAssignedValue(content, name, home, syntax, value)
    }
  }
  return value
}
