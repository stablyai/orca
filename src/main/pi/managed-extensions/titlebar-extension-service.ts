import { rememberPlugin } from '../../agent-hooks/installation/managed-agent-hook-status-report'
import { materializeOmpFreshConfig } from '../../../shared/agent-launch/startup/omp-fresh-config'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { createHash } from 'node:crypto'
import {
  ORCA_PI_AGENT_STATUS_EXTENSION_FILE,
  getPiAgentStatusExtensionSource
} from './agent-status/agent-status-extension-source'
import {
  ORCA_PI_PREFILL_EXTENSION_FILE,
  getPiPrefillExtensionSource
} from './prefill-extension-source'
import { ORCA_PI_EXTENSION_FILE, getPiTitlebarExtensionSource } from './titlebar-extension-source'
import { safeRemoveOverlay } from '../../pty/scrollback/overlay-mirror'
import { migrateLegacyOmpOverlayState } from './legacy-omp-overlay-migration'
import type { PiAgentKind } from '../../../shared/agent-launch/catalog/pi-agent-kind'

const PI_AGENT_SUBDIR = 'agent'
export const ORCA_MANAGED_EXTENSION_MARKER = '@orca-managed-pi-extension'
const OMP_MANAGED_STATUS_EXTENSION_DIR = 'omp-managed-status-extension'

type ReportError = (error: unknown) => void

type PiManagedExtensionEnv = {
  extensionDir?: string
  sourceAgentDir: string
  statusExtensionPath?: string
}

type LegacyOverlayAgentKind = Exclude<PiAgentKind, 'prime-agent'>

// Retain old per-kind roots for upgrade cleanup.
const OVERLAY_ROOT_DIR_NAME: Record<LegacyOverlayAgentKind, string> = {
  pi: 'pi-agent-overlays',
  omp: 'omp-agent-overlays'
}

// Resolve by launched kind; disk-presence fallback would shadow the other agent's extensions.
const AGENT_HOME_DIR_NAME: Record<PiAgentKind, string> = {
  pi: '.pi',
  omp: '.omp',
  'prime-agent': '.prime'
}

export function getDefaultPiAgentDir(kind: PiAgentKind, configDirName: string | undefined): string {
  const root = kind === 'omp' ? configDirName || AGENT_HOME_DIR_NAME.omp : AGENT_HOME_DIR_NAME[kind]
  return join(homedir(), root, PI_AGENT_SUBDIR)
}

function toSafeOverlayDirName(ptyId: string): string {
  return createHash('sha256').update(ptyId).digest('hex').slice(0, 32)
}

export function withOrcaManagedExtensionMarker(source: string): string {
  return source.includes(ORCA_MANAGED_EXTENSION_MARKER)
    ? source
    : `// ${ORCA_MANAGED_EXTENSION_MARKER}\n${source}`
}

export class PiTitlebarExtensionService {
  private getOverlayRoot(kind: LegacyOverlayAgentKind): string {
    return join(getAppEnvironment().getPath('userData'), OVERLAY_ROOT_DIR_NAME[kind])
  }

  private getSourceOverlayDir(sourceAgentDir: string, kind: LegacyOverlayAgentKind): string {
    // Rescue state from overlays used before managed extensions.
    return join(this.getOverlayRoot(kind), toSafeOverlayDirName(`source:${sourceAgentDir}`))
  }

  private getPtyOverlayDir(ptyId: string, kind: LegacyOverlayAgentKind): string {
    // Resolve old PTY-scoped paths for migration cleanup.
    return join(this.getOverlayRoot(kind), toSafeOverlayDirName(ptyId))
  }

  private getLegacyOverlayDir(ptyId: string, kind: LegacyOverlayAgentKind): string {
    return join(this.getOverlayRoot(kind), ptyId)
  }

  private safeRemoveOverlay(overlayDir: string, kind: LegacyOverlayAgentKind): void {
    safeRemoveOverlay(overlayDir, this.getOverlayRoot(kind))
  }

  private readExtension(path: string) {
    try {
      return readFileSync(path, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return undefined
      }
      throw error
    }
  }

  private pathExists = existsSync

  private writeManagedExtension(path: string, source: string, report?: ReportError) {
    let installed: string | undefined
    try {
      installed = this.readExtension(path)
    } catch (error) {
      if (report) {
        report(error)
        return 'failed'
      }
    }
    if (installed === source) {
      return 'written'
    }
    if (installed !== undefined && !installed.includes(ORCA_MANAGED_EXTENSION_MARKER)) {
      report?.(Object.assign(new Error('Extension already exists'), { code: 'EEXIST', path }))
      return 'skipped-user-owned'
    }

    try {
      writeFileSync(path, source)
      return 'written'
    } catch (error) {
      report?.(error)
      return 'failed'
    }
  }

  private ompFallbackDir() {
    return join(getAppEnvironment().getPath('userData'), OMP_MANAGED_STATUS_EXTENSION_DIR)
  }

  private writeOmpFallbackStatusExtension(source: string, report?: ReportError, dir?: string) {
    const fallbackDir = dir ?? this.ompFallbackDir()
    try {
      mkdirSync(fallbackDir, { recursive: true })
    } catch (error) {
      report?.(error)
      return undefined
    }

    const path = join(fallbackDir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
    return this.writeManagedExtension(path, source, report) === 'written' ? path : undefined
  }

  homeWriter(path: string, kind: PiAgentKind) {
    return (report: ReportError) => {
      if (!this.pathExists(path)) {
        return 'missing' as const
      }
      this.installManagedExtensions(path, kind, { report })
      return undefined
    }
  }

  /** Refreshes Orca-owned extension files in a Pi agent dir; user-owned files with these names stay. */
  installManagedExtensions(
    sourceAgentDir: string,
    kind: PiAgentKind,
    options?: { includeStatusExtension?: boolean; report?: ReportError }
  ): PiManagedExtensionEnv {
    const includeStatusExtension = options?.includeStatusExtension !== false
    if (!includeStatusExtension) {
      return { sourceAgentDir }
    }
    const extensionsDir = join(sourceAgentDir, 'extensions')
    try {
      mkdirSync(extensionsDir, { recursive: true })
    } catch (error) {
      options?.report?.(error)
      return { sourceAgentDir }
    }

    if (kind !== 'prime-agent') {
      this.writeManagedExtension(
        join(extensionsDir, ORCA_PI_EXTENSION_FILE),
        withOrcaManagedExtensionMarker(getPiTitlebarExtensionSource(kind)),
        options?.report
      )
      this.writeManagedExtension(
        join(extensionsDir, ORCA_PI_PREFILL_EXTENSION_FILE),
        withOrcaManagedExtensionMarker(getPiPrefillExtensionSource(kind)),
        options?.report
      )
    }
    const statusExtensionPath = join(extensionsDir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
    const statusSource = withOrcaManagedExtensionMarker(getPiAgentStatusExtensionSource(kind))
    const report = options?.report
    const statusResult = this.writeManagedExtension(statusExtensionPath, statusSource, report)

    return {
      extensionDir: extensionsDir,
      sourceAgentDir,
      statusExtensionPath:
        statusResult === 'written'
          ? statusExtensionPath
          : kind === 'omp' && !options?.report
            ? this.writeOmpFallbackStatusExtension(statusSource)
            : undefined
    }
  }

  private ompStatusPath(dir?: string): Record<string, string> {
    const path = join(dir ?? this.ompFallbackDir(), ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
    try {
      const file = this.readExtension(path)
      if (file === undefined || file.includes(ORCA_MANAGED_EXTENSION_MARKER)) {
        return { ORCA_OMP_STATUS_EXTENSION: path }
      }
    } catch {
      // An unreadable file cannot be treated as ours.
    }
    return dir ? this.ompStatusPath() : {}
  }

  private buildOmpFallbackStatusEnv(report?: ReportError, dir?: string): Record<string, string> {
    const source = withOrcaManagedExtensionMarker(getPiAgentStatusExtensionSource('omp'))
    const path = this.writeOmpFallbackStatusExtension(source, report, dir)
    return path ? { ORCA_OMP_STATUS_EXTENSION: path } : {}
  }

  ompDraftExtension() {
    const path = join(this.ompFallbackDir(), ORCA_PI_PREFILL_EXTENSION_FILE)
    const source = withOrcaManagedExtensionMarker(getPiPrefillExtensionSource('omp'))
    return this.writeManagedExtension(path, source) === 'written'
      ? { ORCA_OMP_STATUS_EXTENSION: path }
      : {}
  }

  buildFreshOmpEnv(): Record<string, string> {
    return {
      ORCA_OMP_FRESH_CONFIG: materializeOmpFreshConfig(this.ompFallbackDir())
    }
  }

  rememberOmpFallback(ptyId: string, path?: string) {
    const fallback = this.ompFallbackDir()
    rememberPlugin(ptyId, 'omp', fallback, (report) => {
      this.buildOmpFallbackStatusEnv(report, fallback)
      if (path && this.pathExists(path)) {
        report(Object.assign(new Error('Extension already exists'), { code: 'EEXIST', path }))
      }
    })
  }

  buildPtyEnv(
    ptyId: string,
    existingAgentDir: string | undefined,
    kind: PiAgentKind,
    options?: {
      waiting?: boolean
      materializeDefaultHome?: boolean
      configDirName?: string
      cliOnPath?: boolean
      bareWslShell?: boolean
      includeStatusExtension?: boolean
    }
  ): Record<string, string> {
    const includeStatusExtension = options?.includeStatusExtension !== false
    const freshConfigEnv = kind === 'omp' ? this.buildFreshOmpEnv() : {}
    // WSL can load the userData fallback without installing status in a deselected host home.
    if (kind === 'omp' && options?.bareWslShell && !includeStatusExtension) {
      Object.assign(freshConfigEnv, this.buildOmpFallbackStatusEnv())
    }
    const sourceAgentDir = existingAgentDir || getDefaultPiAgentDir(kind, options?.configDirName)
    if (options?.waiting && kind !== 'prime-agent') {
      const home = options.cliOnPath && this.pathExists(sourceAgentDir)
      const extensions = home ? join(sourceAgentDir, 'extensions') : undefined
      const status: Record<string, string> = kind === 'omp' ? this.ompStatusPath(extensions) : {}
      const path = extensions && join(extensions, ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
      if (kind === 'omp' && (!path || status.ORCA_OMP_STATUS_EXTENSION !== path)) {
        this.rememberOmpFallback(ptyId, path)
      } else if (home) {
        rememberPlugin(ptyId, kind, sourceAgentDir, this.homeWriter(sourceAgentDir, kind))
      }
      if (kind === 'pi') {
        return home ? { ORCA_PI_SOURCE_AGENT_DIR: sourceAgentDir } : {}
      }
      return {
        ...freshConfigEnv,
        ...(home ? { ORCA_OMP_SOURCE_AGENT_DIR: sourceAgentDir } : {}),
        ...status
      }
    }
    if (kind !== 'prime-agent') {
      try {
        this.safeRemoveOverlay(this.getPtyOverlayDir(ptyId, kind), kind)
        this.safeRemoveOverlay(this.getLegacyOverlayDir(ptyId, kind), kind)
      } catch {
        // Locked legacy overlays must not prevent terminal startup.
      }
    }

    // Bare shells must not recreate deleted agent homes (#10196) or write into one whose CLI is gone (#43445).
    const materializeDefaultHome = options?.materializeDefaultHome !== false
    if (
      !materializeDefaultHome &&
      (options?.cliOnPath === false || !this.pathExists(sourceAgentDir))
    ) {
      if (kind === 'omp' && includeStatusExtension) {
        return { ...freshConfigEnv, ...this.buildOmpFallbackStatusEnv() }
      }
      return freshConfigEnv
    }

    if (kind === 'omp') {
      migrateLegacyOmpOverlayState(sourceAgentDir, this.getSourceOverlayDir(sourceAgentDir, 'omp'))
    }

    const installed = this.installManagedExtensions(sourceAgentDir, kind, {
      includeStatusExtension
    })
    const env: Record<string, string> = { ...freshConfigEnv }
    if (kind === 'omp') {
      env.ORCA_OMP_SOURCE_AGENT_DIR = installed.sourceAgentDir
      if (installed.statusExtensionPath) {
        env.ORCA_OMP_STATUS_EXTENSION = installed.statusExtensionPath
      }
    } else if (kind === 'prime-agent') {
      env.ORCA_PRIME_AGENT_SOURCE_AGENT_DIR = installed.sourceAgentDir
    } else {
      env.ORCA_PI_SOURCE_AGENT_DIR = installed.sourceAgentDir
    }
    return env
  }

  clearPty(ptyId: string): void {
    // Teardown lacks agent kind; sweep both PTY roots but preserve source overlays containing user state.
    for (const kind of Object.keys(OVERLAY_ROOT_DIR_NAME) as LegacyOverlayAgentKind[]) {
      try {
        this.safeRemoveOverlay(this.getPtyOverlayDir(ptyId, kind), kind)
        this.safeRemoveOverlay(this.getLegacyOverlayDir(ptyId, kind), kind)
      } catch {
        // Windows AV/indexer locks leave harmless stale overlays; retry on the next spawn/teardown.
      }
    }
  }
}

export const piTitlebarExtensionService = new PiTitlebarExtensionService()
