import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import {
  access,
  chmod,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  getOpenCodeLegacySharedConfigDir,
  OPENCODE2_LEGACY_HOOKS_DIR,
  OPENCODE_LEGACY_HOOKS_DIR
} from './legacy-shared-config-dir'
import { ORCA_OPENCODE_PLUGIN_FILE } from './overlay-dir-names'
import {
  getOpenCode2PluginSource,
  getOpenCodePluginSource
} from './plugin-source/status-plugin-module-source'
import {
  isInstalledOpenCodePluginCurrent,
  isOverlayOpenCodePluginCurrent
} from '../../../shared/agent-launch/plugins/opencode/opencode-installed-plugin'
import {
  writeCanonicalOpenCodePluginAtomically,
  writeOverlayOpenCodePluginAtomically
} from '../../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import {
  openCodeTuiPluginDirName,
  writeOpenCodeTuiPlugin,
  writeOpenCodeTuiPluginDirectory
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'

let cachedSourceBytes: { source: string; bytes: Buffer } | null = null

function encodePluginSource(source: string): Buffer {
  if (cachedSourceBytes?.source === source) {
    return cachedSourceBytes.bytes
  }
  const bytes = Buffer.from(source, 'utf8')
  cachedSourceBytes = { source, bytes }
  return bytes
}

export function writeOpenCodePluginConfig(options: {
  configDir: string
  pluginFileName: string
  getSource: () => string
  installsTuiPlugin: boolean
  tuiOnlyDirectory: string | undefined
  ownership: 'canonical' | 'overlay'
}): void {
  const pluginsDir = join(options.configDir, 'plugins')
  mkdirSync(pluginsDir, { recursive: true })
  const pluginPath = join(pluginsDir, options.pluginFileName)
  const source = options.getSource()
  if (options.tuiOnlyDirectory) {
    writeOpenCodeTuiPluginDirectory(pluginsDir, options.tuiOnlyDirectory, source, options.ownership)
    return
  }
  if (options.installsTuiPlugin) {
    writeOpenCodeTuiPlugin(pluginsDir, options.pluginFileName, source, options.ownership)
  }
  const overlay = options.ownership === 'overlay'
  const sourceBytes = encodePluginSource(source)
  const current = overlay
    ? isOverlayOpenCodePluginCurrent(pluginPath, sourceBytes)
    : isInstalledOpenCodePluginCurrent(pluginPath, sourceBytes)
  if (!current) {
    const write = overlay
      ? writeOverlayOpenCodePluginAtomically
      : writeCanonicalOpenCodePluginAtomically
    write(pluginPath, source)
  }
}

async function resolveCanonicalPluginWritePathAsync(pluginPath: string): Promise<string> {
  try {
    const info = await lstat(pluginPath)
    if (!info.isSymbolicLink()) {
      return pluginPath
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return pluginPath
    }
    throw error
  }
  try {
    return await realpath(pluginPath)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return pluginPath
    }
    throw error
  }
}

async function writeAtomicFileAsync(targetPath: string, content: string): Promise<void> {
  const dir = dirname(targetPath)
  await mkdir(dir, { recursive: true })
  let existingMode: number | undefined
  try {
    existingMode = (await stat(targetPath)).mode & 0o777
  } catch {}
  const tmpPath = join(dir, `.${basename(targetPath)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', mode: existingMode })
    if (existingMode !== undefined) {
      await chmod(tmpPath, existingMode)
    }
    await rename(tmpPath, targetPath)
  } catch (error) {
    await unlink(tmpPath).catch(() => {})
    throw error
  }
}

async function writeCanonicalIfStaleAsync(pluginPath: string, source: string): Promise<void> {
  const existing = await readFile(pluginPath, 'utf8').catch(() => null)
  if (existing === source) {
    return
  }
  const target = await resolveCanonicalPluginWritePathAsync(pluginPath)
  await writeAtomicFileAsync(target, source)
}

export async function refreshLegacySharedOpenCodePluginAsync(options: {
  sharedConfigDir: string
  pluginFileName: string
  getSource: () => string
  installsTuiPlugin: boolean
}): Promise<void> {
  const pluginsDir = join(options.sharedConfigDir, 'plugins')
  const pluginPath = join(pluginsDir, options.pluginFileName)
  let installed: string
  try {
    installed = await readFile(pluginPath, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    console.warn('[OpenCode] Failed to repair legacy status plugin:', pluginPath, error)
    return
  }
  try {
    const source = options.getSource()
    if (options.installsTuiPlugin) {
      await writeCanonicalIfStaleAsync(
        join(pluginsDir, openCodeTuiPluginDirName(options.pluginFileName), 'tui.js'),
        source
      )
    }
    if (installed !== source) {
      await writeCanonicalIfStaleAsync(pluginPath, source)
    }
  } catch (error) {
    console.warn('[OpenCode] Failed to repair legacy status plugin:', pluginPath, error)
  }
}

export async function prepareOpenCodeCanonicalDirAsync(options: {
  targetDir: string
  pluginFileName: string
  getSource: () => string
  installsTuiPlugin: boolean
  tuiOnlyDirectory: string | undefined
  preparedDirs: Set<string>
}): Promise<void> {
  if (options.preparedDirs.has(options.targetDir)) {
    return
  }
  const pluginPath = join(options.targetDir, 'plugins', options.pluginFileName)
  const existing = await readFile(pluginPath, 'utf8').catch(() => null)
  if (existing !== options.getSource()) {
    await writeOpenCodePluginConfigAsync({
      configDir: options.targetDir,
      pluginFileName: options.pluginFileName,
      getSource: options.getSource,
      installsTuiPlugin: options.installsTuiPlugin,
      tuiOnlyDirectory: options.tuiOnlyDirectory
    }).catch(() => {})
  }
  options.preparedDirs.add(options.targetDir)
}

const preparedCanonicalDirsByAgent = {
  opencode: new Set<string>(),
  opencode2: new Set<string>()
}

export function refreshDefaultLegacyOpenCodePluginAsync(
  agent: 'opencode' | 'opencode2'
): Promise<void> {
  const isV2 = agent === 'opencode2'
  return refreshLegacySharedOpenCodePluginAsync({
    sharedConfigDir: getOpenCodeLegacySharedConfigDir(
      getAppEnvironment().getPath('userData'),
      isV2 ? OPENCODE2_LEGACY_HOOKS_DIR : OPENCODE_LEGACY_HOOKS_DIR
    ),
    pluginFileName: isV2 ? 'orca-opencode2-status.js' : ORCA_OPENCODE_PLUGIN_FILE,
    getSource: isV2 ? getOpenCode2PluginSource : getOpenCodePluginSource,
    installsTuiPlugin: isV2
  })
}

export async function prepareDefaultOpenCodePluginsAsync(
  agent: 'opencode' | 'opencode2',
  targetDir: string
): Promise<void> {
  const isV2 = agent === 'opencode2'
  void refreshDefaultLegacyOpenCodePluginAsync(agent)
  await prepareOpenCodeCanonicalDirAsync({
    targetDir,
    pluginFileName: isV2 ? 'orca-opencode2-status.js' : ORCA_OPENCODE_PLUGIN_FILE,
    getSource: isV2 ? getOpenCode2PluginSource : getOpenCodePluginSource,
    installsTuiPlugin: isV2,
    tuiOnlyDirectory: undefined,
    preparedDirs: preparedCanonicalDirsByAgent[agent]
  })
}

export async function openCodeConfigDirExistsAsync(dir: string): Promise<boolean> {
  return access(dir).then(
    () => true,
    () => false
  )
}

export async function writeOpenCodePluginConfigAsync(options: {
  configDir: string
  pluginFileName: string
  getSource: () => string
  installsTuiPlugin: boolean
  tuiOnlyDirectory: string | undefined
}): Promise<void> {
  const pluginsDir = join(options.configDir, 'plugins')
  await mkdir(pluginsDir, { recursive: true })
  const source = options.getSource()
  if (options.tuiOnlyDirectory) {
    const entry = join(pluginsDir, options.tuiOnlyDirectory, 'tui.js')
    await writeCanonicalIfStaleAsync(entry, source)
    return
  }
  if (options.installsTuiPlugin) {
    const entry = join(pluginsDir, openCodeTuiPluginDirName(options.pluginFileName), 'tui.js')
    await writeCanonicalIfStaleAsync(entry, source)
  }
  await writeCanonicalIfStaleAsync(join(pluginsDir, options.pluginFileName), source)
}
