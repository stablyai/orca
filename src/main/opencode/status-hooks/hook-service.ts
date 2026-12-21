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
import {
  readOpenCodeOverlayManifest,
  clearOpenCodeOverlayManifestEntries,
  writeOpenCodeOverlayManifest,
  type OpenCodeOverlayManifest
} from './opencode-overlay-manifest'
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
import { writeOpenCodePluginConfig } from './opencode-plugin-config-writer'
import {
  installOpenCodeStatusFilesAsync,
  type AsyncPluginFs
} from '../../agent-hooks/installation/plugin-agent-hook-fs'
import type { PluginAgentHookWriteOutcome } from '../../agent-hooks/installation/plugin-agent-hook-install'

function isDirectorySync(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

type OpenCodeHookVariant = {
  agent?: 'opencode' | 'opencode2'
  pluginFileName: string
  legacyHooksDir: string
  overlayDir: string
  pluginSource: () => string
  /** Install a TUI copy only for OpenCode variants that support it. */
  installsTuiPlugin?: boolean
  tuiOnlyDirectory?: string
}

export class OpenCodeHookService {
  private readonly agent: 'opencode' | 'opencode2'
  private readonly pluginSource: () => string
  private readonly pluginFileName: string
  private readonly legacyHooksDir: string
  private readonly overlayDir: string
  private readonly installsTuiPlugin: boolean
  private readonly tuiOnlyDirectory: string | undefined
  readonly configDirGc: OpenCodeDirGcLifecycle

  constructor(variant?: OpenCodeHookVariant | (() => string)) {
    const base = {
      pluginFileName: ORCA_OPENCODE_PLUGIN_FILE,
      legacyHooksDir: OPENCODE_LEGACY_HOOKS_DIR,
      overlayDir: OPENCODE_OVERLAY_DIR
    }
    const c: OpenCodeHookVariant =
      typeof variant === 'function'
        ? { ...base, pluginSource: variant }
        : (variant ?? { ...base, pluginSource: getOpenCodePluginSource, installsTuiPlugin: true })
    this.agent = c.agent ?? 'opencode'
    this.pluginSource = c.pluginSource
    this.installsTuiPlugin = c.installsTuiPlugin === true
    this.tuiOnlyDirectory = c.tuiOnlyDirectory
    this.pluginFileName = c.pluginFileName
    this.legacyHooksDir = c.legacyHooksDir
    this.overlayDir = c.overlayDir
    this.configDirGc = new OpenCodeDirGcLifecycle(() => this.getOverlayRoot(), this.pluginFileName)
  }

  clearPty(_ptyId: string): void {}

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
          return 'failed'
        }
      }
      this.writePluginToDirectory(directory, 'overlay')
      owner.configDirGc.reference(directory)
      return 'installed'
    } catch {
      return 'failed'
    }
  }

  buildPtyEnv(ptyId: string, existingConfigDir?: string, defaultConfigDir?: string) {
    return this.buildPtyEnvWithOutcome(ptyId, existingConfigDir, defaultConfigDir).env
  }

  buildPtyEnvWithOutcome(
    ptyId: string,
    existingConfigDir?: string,
    defaultConfigDir?: string
  ): {
    env: Record<string, string>
    outcome: PluginAgentHookWriteOutcome
  } {
    const out = (env: Record<string, string>, outcome: PluginAgentHookWriteOutcome) => ({
      env,
      outcome
    })
    const fail = (env: Record<string, string>, detail?: unknown) =>
      out(env, {
        agent: this.agent,
        state: 'failed',
        ...(detail ? { detail: String(detail) } : {})
      })
    const ok = (env: Record<string, string>, dir: string) =>
      out(env, {
        agent: this.agent,
        state: 'installed',
        targetPath: join(dir, 'plugins', this.pluginFileName)
      })
    if (typeof ptyId !== 'string' || !ptyId.length || ptyId.length > 1024) {
      return fail(existingConfigDir ? { OPENCODE_CONFIG_DIR: existingConfigDir } : {})
    }
    this.refreshLegacySharedPlugin()
    if (!existingConfigDir || existingConfigDir === this.getSharedConfigDir()) {
      const targetDir = defaultConfigDir ?? resolveOpenCodeConfigDirectory()
      try {
        this.writePluginToDirectory(targetDir, 'canonical')
        return ok({}, targetDir)
      } catch (error) {
        return fail({}, error)
      }
    }
    if (!existsSync(existingConfigDir) && !this.tuiOnlyDirectory) {
      return fail({ OPENCODE_CONFIG_DIR: existingConfigDir }, 'Source config directory missing')
    }
    const overlayDir = this.getSourceOverlayDir(existingConfigDir)
    try {
      for (const directory of [this.getOverlayRoot(), overlayDir, join(overlayDir, 'plugins')]) {
        mkdirSync(directory, { recursive: true })
        if (!isSafeDescendCandidate(lstatSync(directory))) {
          return fail({ OPENCODE_CONFIG_DIR: existingConfigDir }, 'Unsafe overlay directory')
        }
      }
      if (existsSync(existingConfigDir)) {
        this.mirrorUserConfig(existingConfigDir, overlayDir)
      }
      this.writePluginToDirectory(overlayDir, 'overlay')
      this.configDirGc.reference(overlayDir)
      return ok({ OPENCODE_CONFIG_DIR: overlayDir }, overlayDir)
    } catch (error) {
      return fail({ OPENCODE_CONFIG_DIR: existingConfigDir }, error)
    }
  }

  installStatusFilesAsync(options: {
    existingConfigDir?: string
    defaultConfigDir: string
    fs?: AsyncPluginFs
  }) {
    return installOpenCodeStatusFilesAsync({
      ...options,
      agent: this.agent,
      sharedConfigDir: this.getSharedConfigDir(),
      overlayRoot: this.getOverlayRoot(),
      getOverlayDir: this.getSourceOverlayDir,
      referenceOverlay: (dir) => this.configDirGc.reference(dir),
      pluginFileName: this.pluginFileName,
      source: this.pluginSource(),
      installsTuiPlugin: this.installsTuiPlugin,
      tuiOnlyDirectory: this.tuiOnlyDirectory
    })
  }

  refreshLegacySharedPlugin(): void {
    if (this.tuiOnlyDirectory) {
      return
    }
    const pluginsDir = join(this.getSharedConfigDir(), 'plugins')
    const pluginPath = join(pluginsDir, this.pluginFileName)
    try {
      const source = this.pluginSource()
      const installed = readFileSync(pluginPath, 'utf8')
      if (this.installsTuiPlugin) {
        writeLegacyOpenCodePluginWithAclRetry(
          join(pluginsDir, openCodeTuiPluginDirName(this.pluginFileName), 'tui.js'),
          () => writeOpenCodeTuiPlugin(pluginsDir, this.pluginFileName, source, 'canonical')
        )
      }
      if (installed !== source) {
        writeLegacyOpenCodePluginWithAclRetry(pluginPath, () =>
          writeCanonicalOpenCodePluginAtomically(pluginPath, source)
        )
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.warn('[OpenCode] Failed to repair legacy status plugin:', pluginPath, error)
      }
    }
  }

  refreshInstalledPlugins(): void {
    this.refreshLegacySharedPlugin()
    const overlayRoot = this.getOverlayRoot()
    const overlays = existsSync(overlayRoot)
      ? readdirSync(overlayRoot).map((n) => join(overlayRoot, n))
      : []
    const configDir = resolveOpenCodeConfigDirectory()
    for (const dir of [configDir, ...overlays]) {
      if (existsSync(join(dir, 'plugins', this.pluginFileName))) {
        try {
          this.writePluginToDirectory(dir, dir === configDir ? 'canonical' : 'overlay')
        } catch (error) {
          console.warn('[OpenCode] Failed to refresh status plugin:', dir, error)
        }
      }
    }
  }

  private getOverlayRoot = (): string =>
    join(getAppEnvironment().getPath('userData'), this.overlayDir)
  private getSourceOverlayDir = (src: string): string =>
    join(this.getOverlayRoot(), sourceOverlayDirName(src))
  private getSharedConfigDir = (): string =>
    getOpenCodeLegacySharedConfigDir(getAppEnvironment().getPath('userData'), this.legacyHooksDir)

  private mirrorUserConfig(sourceDir: string, overlayDir: string): void {
    const tuiDir = this.installsTuiPlugin ? openCodeTuiPluginDirName(this.pluginFileName) : null
    clearOpenCodeOverlayManifestEntries(
      overlayDir,
      readOpenCodeOverlayManifest(overlayDir),
      this.pluginFileName
    )
    const nextManifest: OpenCodeOverlayManifest = {
      topLevelEntries: [],
      pluginEntries: [],
      sourceConfigDir: sourceDir
    }
    const entries = readdirSync(sourceDir, { withFileTypes: true })
    for (const entry of entries) {
      const sourcePath = join(sourceDir, entry.name)
      const isDir =
        entry.name === 'plugins' &&
        (entry.isSymbolicLink() ? isDirectorySync(sourcePath) : entry.isDirectory())
      if (isDir) {
        const resolved = entry.isSymbolicLink() ? realpathSync(sourcePath) : sourcePath
        const overlayPluginsDir = join(overlayDir, 'plugins')
        mkdirSync(overlayPluginsDir, { recursive: true })
        for (const p of readdirSync(resolved, { withFileTypes: true })) {
          if (
            p.name !== this.pluginFileName &&
            p.name !== this.tuiOnlyDirectory &&
            p.name !== tuiDir
          ) {
            mirrorEntry(join(resolved, p.name), join(overlayPluginsDir, p.name))
            nextManifest.pluginEntries.push(p.name)
          }
        }
        continue
      }
      mirrorEntry(sourcePath, join(overlayDir, entry.name))
      nextManifest.topLevelEntries.push(entry.name)
    }
    writeOpenCodeOverlayManifest(overlayDir, nextManifest)
  }

  private writePluginToDirectory(configDir: string, ownership: 'canonical' | 'overlay'): void {
    writeOpenCodePluginConfig({
      configDir,
      ownership,
      pluginFileName: this.pluginFileName,
      getSource: this.pluginSource,
      installsTuiPlugin: this.installsTuiPlugin,
      tuiOnlyDirectory: this.tuiOnlyDirectory
    })
  }
}

export const openCodeHookService = new OpenCodeHookService()
export const openCode2HookService = new OpenCodeHookService({
  agent: 'opencode2',
  pluginFileName: 'orca-opencode2-status.js',
  legacyHooksDir: OPENCODE2_LEGACY_HOOKS_DIR,
  overlayDir: 'opencode2-config-overlays',
  pluginSource: getOpenCode2PluginSource,
  installsTuiPlugin: true
})
