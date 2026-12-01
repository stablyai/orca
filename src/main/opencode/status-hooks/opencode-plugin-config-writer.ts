import { mkdirSync } from 'node:fs'
import { access, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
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
import {
  writeCanonicalOpenCodeFileIfStaleAsync,
  writeOpenCodeTuiPluginDirectoryAsync
} from './opencode-tui-plugin-async'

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
      await writeOpenCodeTuiPluginDirectoryAsync(
        pluginsDir,
        openCodeTuiPluginDirName(options.pluginFileName),
        source,
        openCodeConfigDirExistsAsync
      )
    }
    if (installed !== source) {
      await writeCanonicalOpenCodeFileIfStaleAsync(pluginPath, source)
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
  try {
    await writeOpenCodePluginConfigAsync({
      configDir: options.targetDir,
      pluginFileName: options.pluginFileName,
      getSource: options.getSource,
      installsTuiPlugin: options.installsTuiPlugin,
      tuiOnlyDirectory: options.tuiOnlyDirectory
    })
    options.preparedDirs.add(options.targetDir)
  } catch {
    // Retry on the next launch rather than caching a failed preparation.
  }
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
    installsTuiPlugin: true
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
    installsTuiPlugin: true,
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
    await writeOpenCodeTuiPluginDirectoryAsync(
      pluginsDir,
      options.tuiOnlyDirectory,
      source,
      openCodeConfigDirExistsAsync
    )
    return
  }
  if (options.installsTuiPlugin) {
    await writeOpenCodeTuiPluginDirectoryAsync(
      pluginsDir,
      openCodeTuiPluginDirName(options.pluginFileName),
      source,
      openCodeConfigDirExistsAsync
    )
  }
  await writeCanonicalOpenCodeFileIfStaleAsync(join(pluginsDir, options.pluginFileName), source)
}
