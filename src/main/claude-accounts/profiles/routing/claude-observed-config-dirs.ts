import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { expandHomePrefix } from '#shared/shell/command-resolution/node-cli-command-resolution'
import { writeFileAtomicallyIfUnchanged } from '../../../filesystem/atomic-file-publication'
import {
  createLocalWorktreeGoneProbe,
  isPathMissing,
  isProbeableLocalPath
} from '../../../filesystem/known-sibling-mount-proof'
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
  // null permits creation. An unreadable or incomplete snapshot cannot authorize a write.
  private saved: string | null | undefined
  // WSL/remote paths name no folder here; skip re-statting them on every hook.
  private readonly missing = new Set<string>()

  constructor(
    private readonly filePath: string,
    private readonly getSettings: () => Pick<GlobalSettings, 'agentDefaultEnv'>
  ) {}

  /** Orca's Claude launch-environment setting first, then folders seen in hook transcript paths. */
  list(): string[] {
    this.observed ??= this.load()
    return this.withSettings(this.observed.filter(isConfigDir).slice(0, MAX_OBSERVED_CONFIG_DIRS))
  }

  private withSettings(dirs: string[]): string[] {
    // Read as the launch hands it to Claude, so both mean the same folder.
    const fromSettings = resolveAbsoluteDirOverride(
      expandHomePrefix(this.getSettings().agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR ?? ''),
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
    this.saved = persisted ?? null
    this.observed = [...known.values()]
    if (this.observed.length > MAX_RESTORE_HOMES && persisted !== undefined) {
      persisted = await this.pruneRemovedWrappers(this.observed, persisted)
    }
    if (
      this.observed.length > MAX_RESTORE_HOMES ||
      this.observed.filter(isConfigDir).length > MAX_OBSERVED_CONFIG_DIRS
    ) {
      throw new Error('Cannot verify all observed Claude config folders')
    }
    return { dirs: this.withSettings(this.observed.map(homePath)), persisted }
  }

  private async pruneRemovedWrappers(snapshot: ObservedHome[], persisted: string): Promise<string> {
    // A missing projects folder is normal at startup. Require the home itself to be
    // gone and a known sibling to prove its volume is still mounted.
    const gone = createLocalWorktreeGoneProbe(() => snapshot.map(homePath))
    const kept: ObservedHome[] = []
    for (const home of snapshot) {
      if (typeof home === 'string' || !(await gone(dirname(home.restoreOnly), home.restoreOnly))) {
        kept.push(home)
      }
    }
    if (kept.length === snapshot.length) {
      return persisted
    }
    if (this.observed !== snapshot) {
      throw new Error('Observed Claude config folders changed during cleanup')
    }
    const next = this.save(kept, persisted)
    this.observed = kept
    return next
  }

  private save(homes: ObservedHome[], expected: string | null): string {
    const next = JSON.stringify(homes)
    if (!writeFileAtomicallyIfUnchanged(this.filePath, expected, next, { mode: 0o600 })) {
      throw new Error('Observed Claude config folders changed on disk')
    }
    this.saved = next
    return next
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
    // Limit the restore scan, not its evidence. Dropping the oldest wrapper here
    // would make a later cleanup appear complete without checking its transcript.
    this.observed = [
      ...confirmed.slice(0, MAX_OBSERVED_CONFIG_DIRS),
      ...confirmed.slice(MAX_OBSERVED_CONFIG_DIRS).map((restoreOnly) => ({ restoreOnly })),
      ...next.filter((entry) => typeof entry !== 'string')
    ]
    if (this.saved === undefined) {
      return
    }
    try {
      this.save(this.observed, this.saved)
    } catch (error) {
      console.warn('[claude-profile] Could not save observed Claude config folders:', error)
    }
  }

  private load(): ObservedHome[] {
    try {
      const raw = readFileSync(this.filePath, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) {
        return []
      }
      const homes = parsed.filter(isObservedHome)
      if (homes.length === parsed.length) {
        this.saved = raw
      }
      return homes
    } catch (error) {
      if (isFileMissing(error)) {
        this.saved = null
      }
      return []
    }
  }
}
