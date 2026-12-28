import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { lstat, readdir, stat } from 'node:fs/promises'
import { hasErrorCode, isFileMissing } from '#shared/errors/errno-code'
import { refreshOpenCodeOverlay } from '#shared/agent-launch/plugins/opencode/opencode-overlay-refresh'
import { join } from 'node:path'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync
} from 'node:fs'
import { isSafeDescendCandidate, mirrorEntry } from '../../pty/scrollback/overlay-mirror'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import {
  getOpenCode2PluginSource,
  getOpenCodePluginSource
} from './plugin-source/status-plugin-module-source'
import {
  OPENCODE_OVERLAY_MANIFEST_FILE,
  readOpenCodeOverlayManifest,
  clearOpenCodeOverlayManifestEntries,
  writeOpenCodeOverlayManifest,
  type OpenCodeOverlayManifest
} from './opencode-overlay-manifest'
import { resolveOpenCodeConfigDirectory } from '#shared/agent-launch/plugins/opencode/opencode-config-directory'
import { nodeFileContentsEqual } from '#shared/file-content/node-file-content-equality'
import {
  getOpenCodeLegacySharedConfigDir,
  OPENCODE2_LEGACY_HOOKS_DIR,
  OPENCODE_LEGACY_HOOKS_DIR
} from './legacy-shared-config-dir'
import {
  openCodeServerPluginPaths,
  openCodeTuiPluginDirName,
  resolveOpenCodeTuiSource,
  writeOpenCodeTuiPlugin,
  type ManagedPlugin
} from '#shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { writeLegacyOpenCodePluginWithAclRetry } from './legacy-plugin-acl-retry'
import {
  OPENCODE_OVERLAY_DIR,
  ORCA_OPENCODE_PLUGIN_FILE,
  sourceOverlayDirName
} from './overlay-dir-names'
import { OpenCodeDirGcLifecycle } from './overlay-dir-gc-lifecycle'

import { writeCanonicalOpenCodePluginAtomically } from '#shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { OPENCODE_MARKER } from '../../agent-hooks/installation/opencode-pi-plugin-hook-files'
import { ensureOpenCodeHookRefresh } from '../../agent-hooks/installation/agent-hook-launch-state'
import { readInstalledStatusPlugin } from './installed-status-plugin'
import { writeOpenCodePluginConfig } from './opencode-plugin-config-writer'

type Ownership = 'canonical' | 'overlay'
type OpenCodeHookVariant = {
  pluginFileName: string
  legacyHooksDir: string
  overlayDir: string
  pluginSource: () => string
  /** Install a TUI copy only for OpenCode variants that support it. */
  installsTuiPlugin?: boolean
  tuiOnlyDirectory?: string
}

export class OpenCodeHookService {
  private readonly config: OpenCodeHookVariant
  private readonly pluginFileName: string
  readonly configDirGc: OpenCodeDirGcLifecycle

  constructor(variant?: OpenCodeHookVariant | (() => string)) {
    this.config =
      typeof variant === 'object'
        ? { ...variant }
        : {
            pluginFileName: ORCA_OPENCODE_PLUGIN_FILE,
            legacyHooksDir: OPENCODE_LEGACY_HOOKS_DIR,
            overlayDir: OPENCODE_OVERLAY_DIR,
            pluginSource: variant ?? getOpenCodePluginSource,
            installsTuiPlugin: variant === undefined
          }
    this.pluginFileName = this.config.pluginFileName
    this.configDirGc = new OpenCodeDirGcLifecycle(() => this.getOverlayRoot(), this.pluginFileName)
  }

  installIntoSourceOverlay(
    directory: string,
    sourceConfigDir: string,
    owner: OpenCodeHookService
  ): 'unmatched' | 'installed' | 'failed' {
    if (directory !== owner.getSourceOverlayDir(sourceConfigDir)) {
      return 'unmatched'
    }
    try {
      for (const path of [owner.getOverlayRoot(), directory, join(directory, 'plugins')]) {
        if (!isSafeDescendCandidate(lstatSync(path))) {
          throw Object.assign(new Error('Invalid plugin directory'), { path, code: 'ENOTDIR' })
        }
      }
      this.writePlugin(directory, 'overlay')
      owner.configDirGc.reference(directory)
      return 'installed'
    } catch {
      return 'failed'
    }
  }

  buildPtyEnv(
    ptyId: string,
    existingConfigDir?: string | undefined,
    defaultConfigDir?: string,
    mode: 'managed' | 'legacy' = 'legacy'
  ): Record<string, string> {
    if (typeof ptyId !== 'string' || !ptyId || ptyId.length > 1024) {
      return existingConfigDir ? { OPENCODE_CONFIG_DIR: existingConfigDir } : {}
    }

    this.refreshLegacySharedPlugin(mode === 'managed')

    if (!existingConfigDir || existingConfigDir === this.getSharedConfigDir()) {
      try {
        this.writePlugin(
          defaultConfigDir ?? resolveOpenCodeConfigDirectory(),
          'canonical',
          mode === 'managed'
        )
      } catch {}
      return {}
    }
    const present = existsSync(existingConfigDir)
    if (!present && !this.config.tuiOnlyDirectory) {
      return { OPENCODE_CONFIG_DIR: existingConfigDir }
    }
    const overlayDir = this.getSourceOverlayDir(existingConfigDir)
    try {
      // Owned directories must stay real; a replaced parent redirects both cleanup and writes.
      const plugins = join(overlayDir, 'plugins')
      const directories = [this.getOverlayRoot(), overlayDir, plugins]
      if (this.config.installsTuiPlugin) {
        directories.push(join(plugins, openCodeTuiPluginDirName(this.pluginFileName)))
      }
      for (const directory of directories) {
        mkdirSync(directory, { recursive: true })
        if (!isSafeDescendCandidate(lstatSync(directory))) {
          return { OPENCODE_CONFIG_DIR: existingConfigDir }
        }
      }
      if (present) {
        this.mirrorUserConfig(existingConfigDir, overlayDir)
      }
      this.writePlugin(overlayDir, 'overlay', mode === 'managed')
      this.configDirGc.reference(overlayDir)
      return { OPENCODE_CONFIG_DIR: overlayDir }
    } catch {
      return { OPENCODE_CONFIG_DIR: existingConfigDir }
    }
  }

  private hasManagedPlugin(dir: string) {
    const paths = openCodeServerPluginPaths(join(dir, 'plugins'), this.pluginFileName)
    return Object.values(paths).some((path) => {
      try {
        return this.readPlugin(path).includes(OPENCODE_MARKER)
      } catch {
        return false
      }
    })
  }

  async existingSourceOverlay(source: string, current: () => boolean): Promise<string | undefined> {
    const dir = this.getSourceOverlayDir(source)
    const plugins = join(dir, 'plugins')
    const directory = openCodeTuiPluginDirName(this.pluginFileName)
    const plugin = join(plugins, this.pluginFileName)
    const tui = join(plugins, directory, 'tui.js')
    try {
      for (const path of [this.getOverlayRoot(), dir, plugins, join(plugins, directory)]) {
        if (!isSafeDescendCandidate(await lstat(path))) {
          return undefined
        }
      }
      if (!current() || !(await stat(source)).isDirectory()) {
        return undefined
      }
      await ensureOpenCodeHookRefresh()
      const expected = this.config.pluginSource()
      const { tuiSource, isDerived } = resolveOpenCodeTuiSource(expected, directory)
      const file = await lstat(plugin, { bigint: true })
      const entry = await lstat(tui, { bigint: true })
      if (
        !file.isFile() ||
        !entry.isFile() ||
        !(await nodeFileContentsEqual(plugin, expected)) ||
        !(await nodeFileContentsEqual(tui, tuiSource))
      ) {
        return undefined
      }
      const ready = await refreshOpenCodeOverlay({
        sourceDir: source,
        overlayDir: dir,
        excludedPluginEntries: new Set([this.pluginFileName, directory]),
        tuiEntry: isDerived ? tui : undefined,
        manifestName: OPENCODE_OVERLAY_MANIFEST_FILE,
        current
      })
      if (
        ready &&
        fileStatSignature(await lstat(plugin, { bigint: true })) === fileStatSignature(file) &&
        fileStatSignature(await lstat(tui, { bigint: true })) === fileStatSignature(entry) &&
        current()
      ) {
        return dir
      }
      return undefined
    } catch {
      return undefined
    }
  }

  // Refresh pre-1.4.209 server-only plugins for future loads; running services may retain cached modules.
  private refreshLegacySharedPlugin(
    managed: boolean,
    installed?: ManagedPlugin['installed']
  ): void {
    if (this.config.tuiOnlyDirectory) {
      return
    }
    const pluginsDir = join(this.getSharedConfigDir(), 'plugins')
    const pluginPath = join(pluginsDir, this.pluginFileName)
    const repair = (write: () => void) => writeLegacyOpenCodePluginWithAclRetry(pluginPath, write)
    try {
      if (managed) {
        if (installed || this.hasManagedPlugin(this.getSharedConfigDir())) {
          repair(() => this.writePlugin(this.getSharedConfigDir(), 'canonical', true, installed))
        }
        return
      }
      const legacySource = this.readPlugin(pluginPath)
      const source = this.config.pluginSource()
      // Old-directory services must find the TUI copy or they report under the starter pane.
      writeLegacyOpenCodePluginWithAclRetry(
        join(pluginsDir, openCodeTuiPluginDirName(this.pluginFileName), 'tui.js'),
        () =>
          this.config.installsTuiPlugin &&
          writeOpenCodeTuiPlugin(pluginsDir, this.pluginFileName, source)
      )
      if (legacySource !== source) {
        repair(() => writeCanonicalOpenCodePluginAtomically(pluginPath, source))
      }
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (code === 'ENOENT' || (managed && code === 'EEXIST')) {
        return
      }
      console.warn('[OpenCode] Failed to repair legacy status plugin:', pluginPath, error)
    }
  }

  // Refresh existing installs at startup so OpenCode 2 reloads upgrades before the next pane opens.
  async refreshInstalledPlugins(current: () => boolean): Promise<void> {
    if (!this.config.installsTuiPlugin || this.config.tuiOnlyDirectory) {
      return
    }
    const shared = this.getSharedConfigDir()
    const overlayRoot = this.getOverlayRoot()
    const refresh = async (configDir: string, ownership: Ownership) => {
      try {
        const installed = await readInstalledStatusPlugin(
          configDir,
          this.pluginFileName,
          ownership === 'overlay'
        )
        if (!installed || !current()) {
          return
        }
        if (configDir === shared) {
          this.refreshLegacySharedPlugin(true, installed)
        } else if (ownership === 'canonical' || installed.server !== this.config.pluginSource()) {
          this.writePlugin(configDir, ownership, true, installed)
        }
      } catch (error) {
        if (!isFileMissing(error) && !hasErrorCode(error, 'EEXIST')) {
          console.warn('[OpenCode] Failed to refresh status plugin:', configDir, error)
        }
      }
    }
    await refresh(shared, 'canonical')
    await refresh(resolveOpenCodeConfigDirectory(), 'canonical')
    try {
      if (current() && isSafeDescendCandidate(await lstat(overlayRoot))) {
        for (const name of await readdir(overlayRoot)) {
          await refresh(join(overlayRoot, name), 'overlay')
        }
      }
    } catch (error) {
      if (!isFileMissing(error)) {
        throw error
      }
    }
  }

  private getOverlayRoot(): string {
    return join(getAppEnvironment().getPath('userData'), this.config.overlayDir)
  }

  private getSourceOverlayDir(sourceConfigDir: string): string {
    return join(this.getOverlayRoot(), sourceOverlayDirName(sourceConfigDir))
  }

  private getSharedConfigDir(): string {
    const data = getAppEnvironment().getPath('userData')
    return getOpenCodeLegacySharedConfigDir(data, this.config.legacyHooksDir)
  }

  // Link config for live user edits; keep plugins real so Orca can install a sibling.
  private mirrorUserConfig(sourceDir: string, overlayDir: string): void {
    const previousManifest = readOpenCodeOverlayManifest(overlayDir)
    // Remove only mirrored paths; persistent overlays may contain OpenCode runtime directories.
    clearOpenCodeOverlayManifestEntries(overlayDir, previousManifest, this.pluginFileName)

    const nextManifest: OpenCodeOverlayManifest = {
      topLevelEntries: [],
      pluginEntries: [],
      sourceConfigDir: sourceDir
    }

    for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
      if (entry.name.toLowerCase() === OPENCODE_OVERLAY_MANIFEST_FILE) {
        continue
      }
      const sourcePath = join(sourceDir, entry.name)

      if (entry.name === 'plugins') {
        // Windows junctions report both flags; symlink handling must win.
        const isSymlink = entry.isSymbolicLink()
        let isLinkPointingToDir = false
        if (isSymlink) {
          try {
            isLinkPointingToDir = statSync(sourcePath).isDirectory()
          } catch {
            // Preserve broken/inaccessible symlinks verbatim.
            isLinkPointingToDir = false
          }
        }

        if ((!isSymlink && entry.isDirectory()) || isLinkPointingToDir) {
          // Resolve user plugin links while keeping the overlay directory real to contain writes.
          const resolvedSource = isLinkPointingToDir ? realpathSync(sourcePath) : sourcePath
          const overlayPluginsDir = join(overlayDir, 'plugins')
          mkdirSync(overlayPluginsDir, { recursive: true })
          for (const pluginEntry of readdirSync(resolvedSource, { withFileTypes: true })) {
            // Never mirror Orca’s filename: installation would overwrite the user’s target.
            if (
              pluginEntry.name === this.pluginFileName ||
              pluginEntry.name === this.config.tuiOnlyDirectory ||
              (this.config.installsTuiPlugin &&
                pluginEntry.name === openCodeTuiPluginDirName(this.pluginFileName))
            ) {
              continue
            }
            mirrorEntry(
              join(resolvedSource, pluginEntry.name),
              join(overlayPluginsDir, pluginEntry.name)
            )
            nextManifest.pluginEntries.push(pluginEntry.name)
          }
          continue
        }
      }

      mirrorEntry(sourcePath, join(overlayDir, entry.name))
      nextManifest.topLevelEntries.push(entry.name)
    }

    writeOpenCodeOverlayManifest(overlayDir, nextManifest)
  }

  private readPlugin = (path: string) => readFileSync(path, 'utf8')

  private writePlugin(
    configDir: string,
    ownership: Ownership,
    managed = false,
    installed?: ManagedPlugin['installed']
  ): void {
    if (managed && !this.config.installsTuiPlugin) {
      return
    }
    writeOpenCodePluginConfig({
      configDir,
      ownership,
      pluginFileName: this.pluginFileName,
      getSource: () => this.config.pluginSource(),
      installsTuiPlugin: this.config.installsTuiPlugin === true,
      tuiOnlyDirectory: this.config.tuiOnlyDirectory,
      managed: managed ? { read: this.readPlugin, marker: OPENCODE_MARKER, installed } : undefined
    })
  }
}

export const openCodeHookService = new OpenCodeHookService()
export const openCode2HookService = new OpenCodeHookService({
  pluginFileName: 'orca-opencode2-status.js',
  legacyHooksDir: OPENCODE2_LEGACY_HOOKS_DIR,
  overlayDir: 'opencode2-config-overlays',
  pluginSource: getOpenCode2PluginSource,
  installsTuiPlugin: true
})
