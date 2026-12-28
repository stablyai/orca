import { materializeOmpFreshConfig } from '../../../shared/agent-launch/startup/omp-fresh-config'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { createHash } from 'node:crypto'
import { nodeFileContentsEqual } from '#shared/file-content/node-file-content-equality'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../filesystem/durable-file-write'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { pendingOmpHookRefresh } from '../../agent-hooks/installation/agent-hook-launch-state'
import {
  usableAgentDir,
  usableOmpConfigDir
} from '../../agent-hooks/installation/plugin-hook-directories'
import { readShellStartupEnvVarsAsync } from '../../pty/shell-startup/shell-startup-env-async'
import {
  ORCA_PI_AGENT_STATUS_EXTENSION_FILE,
  getPiAgentStatusExtensionSource
} from './agent-status/agent-status-extension-source'
import {
  ORCA_PI_PREFILL_EXTENSION_FILE,
  getPiPrefillExtensionSource
} from './prefill-extension-source'
import { ORCA_PI_EXTENSION_FILE, getPiTitlebarExtensionSource } from './titlebar-extension-source'
import { isSafeDescendCandidate, safeRemoveOverlay } from '../../pty/scrollback/overlay-mirror'
import { migrateLegacyOmpOverlayState } from './legacy-omp-overlay-migration'
import type { PiAgentKind } from '../../../shared/agent-launch/catalog/pi-agent-kind'

const PI_AGENT_SUBDIR = 'agent'
export const ORCA_MANAGED_EXTENSION_MARKER = '@orca-managed-pi-extension'
const OMP_MANAGED_STATUS_EXTENSION_DIR = 'omp-managed-status-extension'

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

  private writeManagedExtension(path: string, source: string) {
    let installed: string | undefined
    try {
      installed = this.readExtension(path)
    } catch {
      return 'failed'
    }
    if (installed === source) {
      return 'written'
    }
    if (installed !== undefined && !installed.includes(ORCA_MANAGED_EXTENSION_MARKER)) {
      return 'skipped-user-owned'
    }

    try {
      writeFileSync(path, source)
      return 'written'
    } catch {
      return 'failed'
    }
  }

  private ompFallbackDir() {
    return join(getAppEnvironment().getPath('userData'), OMP_MANAGED_STATUS_EXTENSION_DIR)
  }

  private writeOmpFallbackStatusExtension(source: string) {
    const fallbackDir = this.ompFallbackDir()
    try {
      mkdirSync(fallbackDir, { recursive: true })
    } catch {
      return undefined
    }

    const path = join(fallbackDir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
    return this.writeManagedExtension(path, source) === 'written' ? path : undefined
  }

  /** Refreshes Orca-owned extension files in a Pi agent dir; user-owned files with these names stay. */
  installManagedExtensions(
    sourceAgentDir: string,
    kind: PiAgentKind,
    piAgentDir?: string
  ): PiManagedExtensionEnv {
    const statusSource = withOrcaManagedExtensionMarker(getPiAgentStatusExtensionSource(kind))
    // Pi auto-loads every extension in a shared home. OMP supports an explicit --extension.
    if (
      kind === 'omp' &&
      relative(piAgentDir ?? getDefaultPiAgentDir('pi', undefined), sourceAgentDir) === ''
    ) {
      return {
        sourceAgentDir,
        statusExtensionPath: this.writeOmpFallbackStatusExtension(statusSource)
      }
    }
    const extensionsDir = join(sourceAgentDir, 'extensions')
    try {
      mkdirSync(extensionsDir, { recursive: true })
    } catch {
      return { sourceAgentDir }
    }

    if (kind !== 'prime-agent') {
      this.writeManagedExtension(
        join(extensionsDir, ORCA_PI_EXTENSION_FILE),
        withOrcaManagedExtensionMarker(getPiTitlebarExtensionSource(kind))
      )
      this.writeManagedExtension(
        join(extensionsDir, ORCA_PI_PREFILL_EXTENSION_FILE),
        withOrcaManagedExtensionMarker(getPiPrefillExtensionSource(kind))
      )
    }
    const statusExtensionPath = join(extensionsDir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
    const statusResult = this.writeManagedExtension(statusExtensionPath, statusSource)

    return {
      extensionDir: extensionsDir,
      sourceAgentDir,
      statusExtensionPath:
        statusResult === 'written'
          ? statusExtensionPath
          : kind === 'omp'
            ? this.writeOmpFallbackStatusExtension(statusSource)
            : undefined
    }
  }

  buildFreshOmpEnv(): Record<string, string> {
    return {
      ORCA_OMP_FRESH_CONFIG: materializeOmpFreshConfig(this.ompFallbackDir())
    }
  }

  // Typed Pi loads the installed file itself, including its unsent-draft reporting.
  async refreshInstalledStatusExtensions(
    kind: 'pi' | 'omp',
    enabled: () => boolean
  ): Promise<void> {
    const home = homedir()
    const dirs = new Set<string>()
    if (kind === 'omp') {
      dirs.add(this.ompFallbackDir())
    }
    dirs.add(join(getDefaultPiAgentDir(kind, undefined), 'extensions'))
    const { SHELL, XDG_CONFIG_HOME } = process.env
    const keys = kind === 'omp' ? ['PI_CONFIG_DIR', 'PI_CODING_AGENT_DIR'] : ['PI_CODING_AGENT_DIR']
    const shell = await readShellStartupEnvVarsAsync(keys, home, SHELL, XDG_CONFIG_HOME)
    for (const key of keys) {
      const resolve = key === 'PI_CONFIG_DIR' ? usableOmpConfigDir : usableAgentDir
      for (const value of [process.env[key], ...(shell[key] ?? [])]) {
        const dir = resolve(value, home)
        if (dir) {
          dirs.add(join(dir, 'extensions'))
        }
      }
    }
    for (const dir of dirs) {
      if (!enabled() || !isAbsolute(dir) || dir.startsWith('\\\\')) {
        continue
      }
      const path = join(dir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
      try {
        const info = await lstat(path, { bigint: true })
        if (
          !info.isFile() ||
          info.nlink !== 1n ||
          info.size > 1024 * 1024 ||
          !isSafeDescendCandidate(await lstat(dir))
        ) {
          continue
        }
        const previous = await readFile(path, 'utf8')
        if (
          !previous.startsWith(`// ${ORCA_MANAGED_EXTENSION_MARKER}\n`) ||
          !previous.includes(`const CONFIGURED_HOOK_PATH = '/hook/${kind}'`) ||
          !previous.includes('ORCA_AGENT_HOOK_ENDPOINT') ||
          !previous.trimEnd().endsWith('\n  })\n}')
        ) {
          continue
        }
        const source = withOrcaManagedExtensionMarker(getPiAgentStatusExtensionSource(kind))
        if (!previous.includes(source) && enabled()) {
          await writeFileDurableIfCurrent(
            durableWriteTempPath(path),
            path,
            source,
            async () =>
              isSafeDescendCandidate(await lstat(dir)) &&
              (await nodeFileContentsEqual(path, previous)) &&
              fileStatSignature(await lstat(path, { bigint: true })) === fileStatSignature(info) &&
              enabled(),
            Number(info.mode) & 0o777
          )
        }
      } catch {
        // Missing, unreadable or concurrently replaced files wait for an explicit launch.
      }
    }
  }

  /** A typed OMP launch needs --extension. Bare shells may reuse a current copy, never repair it. */
  existingOmpStatusExtension(existingAgentDir?: string, configDirName?: string) {
    const refresh = pendingOmpHookRefresh()
    const lookup = () => this.findOmpStatusExtension(existingAgentDir, configDirName)
    return withTimeout(
      refresh ? refresh.then(lookup, lookup) : lookup(),
      refresh ? 300 : 100,
      undefined
    )
  }

  private async findOmpStatusExtension(existingAgentDir?: string, configDirName?: string) {
    const agentDir = existingAgentDir || getDefaultPiAgentDir('omp', configDirName)
    for (const dir of [join(agentDir, 'extensions'), this.ompFallbackDir()]) {
      if (!isAbsolute(dir) || dir.startsWith('\\\\')) {
        continue
      }
      const path = join(dir, ORCA_PI_AGENT_STATUS_EXTENSION_FILE)
      try {
        const info = await lstat(path)
        if (!info.isFile()) {
          continue
        }
        const source = withOrcaManagedExtensionMarker(getPiAgentStatusExtensionSource('omp'))
        if (info.size === Buffer.byteLength(source) && (await readFile(path, 'utf8')) === source) {
          return path
        }
      } catch {
        // Missing or unreadable copies wait for an explicit launch.
      }
    }
    return undefined
  }

  buildPtyEnv(
    ptyId: string,
    existingAgentDir: string | undefined,
    kind: PiAgentKind,
    options?: { configDirName?: string; piAgentDir?: string }
  ): Record<string, string> {
    const freshConfigEnv = kind === 'omp' ? this.buildFreshOmpEnv() : {}
    const sourceAgentDir = existingAgentDir || getDefaultPiAgentDir(kind, options?.configDirName)
    if (kind !== 'prime-agent') {
      try {
        this.safeRemoveOverlay(this.getPtyOverlayDir(ptyId, kind), kind)
        this.safeRemoveOverlay(this.getLegacyOverlayDir(ptyId, kind), kind)
      } catch {
        // Locked legacy overlays must not prevent terminal startup.
      }
    }

    if (kind === 'omp') {
      migrateLegacyOmpOverlayState(sourceAgentDir, this.getSourceOverlayDir(sourceAgentDir, 'omp'))
    }

    const installed = this.installManagedExtensions(sourceAgentDir, kind, options?.piAgentDir)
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
