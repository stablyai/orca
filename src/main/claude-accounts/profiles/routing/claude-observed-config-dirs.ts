import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { isPathMissing, isProbeableLocalPath } from '../../../filesystem/known-sibling-mount-proof'
import { isDirectory } from '../claude-profile-homes'

const MAX_OBSERVED_CONFIG_DIRS = 32
// A wrapper can report before projects exists. Give restore a separate budget for those homes.
const MAX_RESTORE_HOMES = MAX_OBSERVED_CONFIG_DIRS * 2

// Plain strings also feed theme sync. A hook alone must not make its parent a write target.
type ObservedHome = string | { restoreOnly: string }

function isConfigDir(dir: unknown): dir is string {
  return typeof dir === 'string' && isAbsolute(dir)
}

function isObservedHome(value: unknown): value is ObservedHome {
  return (
    isConfigDir(value) ||
    (typeof value === 'object' &&
      value !== null &&
      'restoreOnly' in value &&
      Object.keys(value).length === 1 &&
      isConfigDir(value.restoreOnly))
  )
}

function homePath(home: ObservedHome): string {
  return typeof home === 'string' ? home : home.restoreOnly
}

/** Claude config folders Orca saw in use but the login shell does not name, e.g. a wrapper's CLAUDE_CONFIG_DIR. */
export class ClaudeObservedConfigDirs {
  private observed: ObservedHome[] | undefined
  // WSL/remote paths name no folder here; skip re-statting them on every hook.
  private readonly missing = new Set<string>()

  constructor(
    private readonly filePath: string,
    private readonly getSettings: () => Pick<GlobalSettings, 'agentDefaultEnv'>
  ) {}

  /** Orca's Claude launch-environment setting first, then folders seen in hook transcript paths. */
  list(): string[] {
    this.observed ??= this.load()
    return this.withSettings(this.observed.filter(isConfigDir))
  }

  private withSettings(dirs: string[]): string[] {
    const fromSettings = resolveAbsoluteDirOverride(
      this.getSettings().agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR,
      ''
    )
    return fromSettings ? [fromSettings, ...dirs] : dirs
  }

  /** A cached best-effort list cannot prove a saved conversation is absent. */
  async listForRestore(): Promise<{ dirs: string[]; persisted: string | undefined }> {
    let dirs: ObservedHome[] = []
    let persisted: string | undefined
    try {
      persisted = await readFile(this.filePath, 'utf8')
      const saved: unknown = JSON.parse(persisted)
      if (!Array.isArray(saved) || !saved.every(isObservedHome)) {
        throw new Error('Invalid observed Claude config folders')
      }
      dirs = saved
    } catch (error) {
      // A dangling link also gives readFile ENOENT.
      if (!isFileMissing(error) || !(await isPathMissing(this.filePath))) {
        throw error
      }
    }
    // A later restore must still check these homes if the registry disappears.
    const known = new Map<string, ObservedHome>()
    for (const home of [...(this.observed ?? []), ...dirs]) {
      const path = homePath(home)
      if (typeof home === 'string' || !known.has(path)) {
        known.set(path, home)
      }
    }
    const homes = [...known.values()]
    if (
      known.size > MAX_RESTORE_HOMES ||
      homes.filter(isConfigDir).length > MAX_OBSERVED_CONFIG_DIRS
    ) {
      throw new Error('Cannot verify all observed Claude config folders')
    }
    this.observed = homes
    return { dirs: this.withSettings([...known.keys()]), persisted }
  }

  /** Claude writes `<config>/projects/<encoded-cwd>/<id>.jsonl`; other shapes are ignored. */
  observeTranscriptPath(transcriptPath: string): void {
    if (!isProbeableLocalPath(transcriptPath)) {
      return
    }
    const projectsDir = dirname(dirname(resolve(transcriptPath)))
    const configDir = dirname(projectsDir)
    this.observed ??= this.load()
    if (
      basename(projectsDir) !== 'projects' ||
      this.observed.includes(configDir) ||
      this.missing.has(configDir)
    ) {
      return
    }
    let home: ObservedHome = configDir
    if (!isDirectory(projectsDir)) {
      if (!isDirectory(configDir)) {
        this.missing.add(configDir)
        return
      }
      // The default home is always scanned. Remember wrappers even before the first prompt.
      if (
        configDir === resolve(homedir(), '.claude') ||
        this.observed.some((entry) => homePath(entry) === configDir)
      ) {
        return
      }
      home = { restoreOnly: configDir }
    }
    const next = [home, ...this.observed.filter((entry) => homePath(entry) !== configDir)]
    const confirmed = next.filter(isConfigDir)
    // Keep the existing 32 theme targets independent of early hooks. Retired targets still
    // matter for restore. One extra entry makes an incomplete scan fail even after restart.
    this.observed = [
      ...confirmed.slice(0, MAX_OBSERVED_CONFIG_DIRS),
      ...confirmed.slice(MAX_OBSERVED_CONFIG_DIRS).map((restoreOnly) => ({ restoreOnly })),
      ...next.filter((entry) => typeof entry !== 'string')
    ].slice(0, MAX_RESTORE_HOMES + 1)
    try {
      writeFileAtomically(this.filePath, JSON.stringify(this.observed), { mode: 0o600 })
    } catch (error) {
      console.warn('[claude-profile] Could not save observed Claude config folders:', error)
    }
  }

  private load(): ObservedHome[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'))
      return Array.isArray(parsed) ? parsed.filter(isObservedHome) : []
    } catch {
      return []
    }
  }
}
