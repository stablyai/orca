import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { isPathMissing } from '../../../filesystem/known-sibling-mount-proof'
import { isDirectory } from '../claude-profile-homes'

const MAX_OBSERVED_CONFIG_DIRS = 32

function isConfigDir(dir: unknown): dir is string {
  return typeof dir === 'string' && isAbsolute(dir)
}

/** Claude config folders Orca saw in use but the login shell does not name, e.g. a wrapper's CLAUDE_CONFIG_DIR. */
export class ClaudeObservedConfigDirs {
  private observed: string[] | undefined
  // WSL/remote paths name no folder here; skip re-statting them on every hook.
  private readonly missing = new Set<string>()

  constructor(
    private readonly filePath: string,
    private readonly getSettings: () => Pick<GlobalSettings, 'agentDefaultEnv'>
  ) {}

  /** Orca's Claude launch-environment setting first, then folders seen in hook transcript paths. */
  list(): string[] {
    this.observed ??= this.load()
    return this.withSettings(this.observed)
  }

  private withSettings(dirs: string[]): string[] {
    const fromSettings = resolveAbsoluteDirOverride(
      this.getSettings().agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR,
      ''
    )
    return fromSettings ? [fromSettings, ...dirs] : dirs
  }

  /** A cached best-effort list cannot prove a saved conversation is absent. */
  async listForRestore(): Promise<string[]> {
    let dirs: string[] = []
    try {
      const saved: unknown = JSON.parse(await readFile(this.filePath, 'utf8'))
      if (!Array.isArray(saved) || !saved.every(isConfigDir)) {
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
    const known = [...new Set([...(this.observed ?? []), ...dirs])]
    if (known.length > MAX_OBSERVED_CONFIG_DIRS) {
      throw new Error('Cannot verify all observed Claude config folders')
    }
    this.observed = known
    return this.withSettings(known)
  }

  /** Claude writes `<config>/projects/<encoded-cwd>/<id>.jsonl`; other shapes are ignored. */
  observeTranscriptPath(transcriptPath: string): void {
    if (!isAbsolute(transcriptPath)) {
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
    if (!isDirectory(projectsDir)) {
      // A hooked config folder exists locally even before Claude creates `projects`.
      if (!isDirectory(configDir)) {
        this.missing.add(configDir)
      }
      return
    }
    this.observed = [configDir, ...this.observed].slice(0, MAX_OBSERVED_CONFIG_DIRS)
    try {
      writeFileAtomically(this.filePath, JSON.stringify(this.observed), { mode: 0o600 })
    } catch (error) {
      console.warn('[claude-profile] Could not save observed Claude config folders:', error)
    }
  }

  private load(): string[] {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.filePath, 'utf8'))
      return Array.isArray(parsed) ? parsed.filter(isConfigDir) : []
    } catch {
      return []
    }
  }
}
