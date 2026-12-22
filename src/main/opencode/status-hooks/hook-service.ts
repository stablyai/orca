import * as hooks from '../../agent-hooks/installation/managed-agent-hook-status-report'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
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
import {
  getOpenCode2PluginSource,
  getOpenCodePluginSource
} from './plugin-source/status-plugin-module-source'
import * as manifest from './opencode-overlay-manifest'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import {
  getOpenCodeLegacySharedConfigDir,
  OPENCODE2_LEGACY_HOOKS_DIR,
  OPENCODE_LEGACY_HOOKS_DIR
} from './legacy-shared-config-dir'
import {
  openCodeTuiPluginDirName,
  writeOpenCodeTuiPlugin
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { writeLegacyOpenCodePluginWithAclRetry } from './legacy-plugin-acl-retry'
import {
  OPENCODE_OVERLAY_DIR,
  ORCA_OPENCODE_PLUGIN_FILE,
  sourceOverlayDirName
} from './overlay-dir-names'
import { OpenCodeDirGcLifecycle } from './overlay-dir-gc-lifecycle'

import { writeCanonicalOpenCodePluginAtomically } from '../../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { OPENCODE_MARKER } from '../../agent-hooks/installation/opencode-pi-plugin-hook-files'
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

  clearPty(id: string): void {
    hooks.waitingPlugins.delete(id)
  }

  installIntoSourceOverlay(
    directory: string,
    sourceConfigDir: string,
    owner: OpenCodeHookService,
    managed = false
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
      this.writePlugin(directory, 'overlay', managed)
      owner.configDirGc.reference(directory)
      return 'installed'
    } catch (error) {
      if (managed) {
        throw error
      }
      return 'failed'
    }
  }

  remember(id: string, source: string | undefined, home: string, owner = this) {
    const path = source ? owner.getSourceOverlayDir(source) : home
    hooks.rememberPlugin(id, this === openCode2HookService ? 'opencode2' : 'opencode', path, () => {
      if (!source) {
        return this.writePlugin(path, 'canonical', true)
      }
      if (!existsSync(source)) {
        return 'missing'
      }
      this.installIntoSourceOverlay(path, source, owner, true)
      return undefined
    })
  }

  buildPtyEnv(
    ptyId: string,
    existingConfigDir?: string | undefined,
    defaultConfigDir?: string,
    mode: 'probing' | 'waiting' | 'managed' | 'legacy' = 'legacy'
  ): Record<string, string> {
    if (typeof ptyId !== 'string' || !ptyId || ptyId.length > 1024) {
      return existingConfigDir ? { OPENCODE_CONFIG_DIR: existingConfigDir } : {}
    }

    if (mode === 'legacy') {
      this.refreshLegacySharedPlugin()
    }

    const prepare = (dir: string, source?: string) => {
      if (mode === 'waiting' || mode === 'probing') {
        this.remember(ptyId, source, dir)
        if (mode === 'probing' && this === openCodeHookService) {
          openCode2HookService.remember(ptyId, source, dir, this)
        }
      } else {
        this.writePlugin(dir, source ? 'overlay' : 'canonical', mode === 'managed')
      }
    }
    if (!existingConfigDir || existingConfigDir === this.getSharedConfigDir()) {
      try {
        prepare(defaultConfigDir ?? resolveOpenCodeConfigDirectory())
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
      for (const directory of [this.getOverlayRoot(), overlayDir, join(overlayDir, 'plugins')]) {
        mkdirSync(directory, { recursive: true })
        if (!isSafeDescendCandidate(lstatSync(directory))) {
          return { OPENCODE_CONFIG_DIR: existingConfigDir }
        }
      }
      if (present) {
        this.mirrorUserConfig(existingConfigDir, overlayDir, mode === 'probing')
      }
      prepare(overlayDir, existingConfigDir)
      this.configDirGc.reference(overlayDir)
      return { OPENCODE_CONFIG_DIR: overlayDir }
    } catch {
      return { OPENCODE_CONFIG_DIR: existingConfigDir }
    }
  }

  private hasPlugin(dir: string) {
    return existsSync(join(dir, 'plugins', this.pluginFileName))
  }

  // Refresh pre-1.4.209 server-only plugins for future loads; running services may retain cached modules.
  refreshLegacySharedPlugin(managed = false): void {
    if (this.config.tuiOnlyDirectory) {
      return
    }
    const pluginsDir = join(this.getSharedConfigDir(), 'plugins')
    const pluginPath = join(pluginsDir, this.pluginFileName)
    const repair = (write: () => void) => writeLegacyOpenCodePluginWithAclRetry(pluginPath, write)
    try {
      if (managed) {
        if (this.hasPlugin(this.getSharedConfigDir())) {
          repair(() => this.writePlugin(this.getSharedConfigDir(), 'canonical', true))
        }
        return
      }
      const installed = this.readPlugin(pluginPath)
      const source = this.config.pluginSource()
      // Old-directory services must find the TUI copy or they report under the starter pane.
      writeLegacyOpenCodePluginWithAclRetry(
        join(pluginsDir, openCodeTuiPluginDirName(this.pluginFileName), 'tui.js'),
        () => this.writeTui(pluginsDir, source, 'canonical')
      )
      if (installed !== source) {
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
  refreshInstalledPlugins(managed = false): void {
    this.refreshLegacySharedPlugin(managed)
    const overlayRoot = this.getOverlayRoot()
    const overlays = existsSync(overlayRoot)
      ? readdirSync(overlayRoot).map((name) => join(overlayRoot, name))
      : []
    const configDir = resolveOpenCodeConfigDirectory()
    for (const dir of [configDir, ...overlays]) {
      if (!this.hasPlugin(dir)) {
        continue
      }
      try {
        this.writePlugin(dir, dir === configDir ? 'canonical' : 'overlay', managed)
      } catch (error) {
        console.warn('[OpenCode] Failed to refresh status plugin:', dir, error)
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
  private mirrorUserConfig(sourceDir: string, overlayDir: string, probing: boolean): void {
    const previous = manifest.readOpenCodeOverlayManifest(overlayDir)
    // Remove only mirrored paths; persistent overlays may contain OpenCode runtime directories.
    manifest.clearOpenCodeOverlayManifestEntries(overlayDir, previous, this.pluginFileName)

    const nextManifest: manifest.OpenCodeOverlayManifest = {
      topLevelEntries: [],
      pluginEntries: [],
      sourceConfigDir: sourceDir
    }

    for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
      if (entry.name.toLowerCase() === manifest.OPENCODE_OVERLAY_MANIFEST_FILE) {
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
          const alternate = probing ? openCode2HookService.pluginFileName : undefined
          for (const pluginEntry of readdirSync(resolvedSource, { withFileTypes: true })) {
            // Never mirror Orca’s filename: installation would overwrite the user’s target.
            if (
              pluginEntry.name === alternate ||
              (alternate && pluginEntry.name === openCodeTuiPluginDirName(alternate)) ||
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

    manifest.writeOpenCodeOverlayManifest(overlayDir, nextManifest)
  }

  private writeTui(dir: string, source: string, ownership: Ownership, managed = false) {
    if (this.config.installsTuiPlugin) {
      const guard = managed ? { read: this.readPlugin, marker: OPENCODE_MARKER } : undefined
      writeOpenCodeTuiPlugin(dir, this.pluginFileName, source, ownership, guard)
    }
  }

  private readPlugin = (path: string) => readFileSync(path, 'utf8')

  private writePlugin(configDir: string, ownership: Ownership, managed = false): void {
    if (managed) {
      return this.writeTui(join(configDir, 'plugins'), this.config.pluginSource(), ownership, true)
    }
    writeOpenCodePluginConfig({
      configDir,
      ownership,
      pluginFileName: this.pluginFileName,
      getSource: () => this.config.pluginSource(),
      installsTuiPlugin: this.config.installsTuiPlugin === true,
      tuiOnlyDirectory: this.config.tuiOnlyDirectory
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
