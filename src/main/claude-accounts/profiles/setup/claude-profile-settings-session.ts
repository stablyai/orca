import { existsSync, statSync } from 'node:fs'
import { CLAUDE_ORCA_THEME_SETTING } from '../../../claude/theme-sync/claude-code-theme-setting'
import { ClaudeHookService } from '../../../claude/hook-service'
import {
  claudeProfileMarkerPath,
  readClaudeProfileObject,
  prepareClaudeProfileDirectory,
  resolveClaudeDefaultHome,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import {
  createClaudeProfileReport,
  runClaudeProfileSurface,
  warnClaudeProfile,
  type ClaudeProfileReport
} from '../claude-profile-report'
import {
  ClaudeProfileSettingsChangedError,
  claudeProfileSettingsPaths,
  syncClaudeProfileSettings,
  type ClaudeProfileSettingsSource
} from './claude-profile-settings'
import { lstatIfPresent } from './claude-profile-prompt-history'

/** What every account in one settings session shares. */
export type ClaudeProfileSettingsSessionData = {
  dataRoot: string
  userHome: string
  userConfigDir: string | undefined
  hooks: boolean
  claudeVersion: string | undefined
}

export type ClaudeProfileSettingsRequest = {
  type: 'sync'
  seq: number
  profile: ClaudeProfileDescriptor
  /** Background accounts from the same save share a defaults read. */
  sourceVersion: number
  priority: boolean
}

export type ClaudeProfileSettingsSessionInput =
  | ClaudeProfileSettingsRequest
  /** Finish the account in progress and exit; also sent at quit. */
  | { type: 'close' }

export type ClaudeProfileSettingsSessionOutput =
  | { type: 'account'; accountId: string; seq: number; report: ClaudeProfileReport }
  /** Nothing left after request `seq`; the session waits for more or `close`. */
  | { type: 'drained'; seq: number }

type SessionDeps = {
  post: (message: ClaudeProfileSettingsSessionOutput) => void
  /** The System default's theme before Orca's theme sync replaced it; undefined when unknown. */
  readThemeBeforeOrca: () => Promise<string | null | undefined>
}

// Each attempt rereads the account copy, so an edit that keeps landing is merged, never replaced.
const CHANGED_ATTEMPTS = 3

/**
 * Settings and hooks for one prepared account folder; never creates or writes a missing one.
 * `inSetup`: called by setup itself, after its ownership checks and before its marker.
 */
export async function syncClaudeProfileAccountSettings(
  data: ClaudeProfileSettingsSessionData,
  profile: ClaudeProfileDescriptor,
  source: ClaudeProfileSettingsSource,
  installHooks: ((configDir: string) => void) | null,
  options: { background?: boolean; inSetup?: boolean } = {}
): Promise<ClaudeProfileReport> {
  const report = createClaudeProfileReport()
  const home = profile.home
  // Without a readable System file the copy is left alone, but hooks are still installed below.
  const unknownSource = source.input.kind !== 'present'
  try {
    // A folder setup has not finished, or one being removed, is left to setup.
    if (
      (!options.inSetup && !existsSync(claudeProfileMarkerPath(profile))) ||
      !lstatIfPresent(home)?.isDirectory()
    ) {
      report.surfaces['settings.json'] = unknownSource ? 'unknown' : 'absent'
      return report
    }
    // Setup's ownership checks, so a linked or foreign folder is never written.
    prepareClaudeProfileDirectory(data.dataRoot, profile, data.userHome, data.userConfigDir)
  } catch (error) {
    if (unknownSource) {
      report.surfaces['settings.json'] = 'unknown'
    } else {
      report.surfaces['settings.json'] = 'failed'
      warnClaudeProfile(report, 'settings.json', error)
    }
    return report
  }
  const defaultHome = resolveClaudeDefaultHome(data.userHome, data.userConfigDir)
  const [, target, record] = claudeProfileSettingsPaths(home, defaultHome)
  await runClaudeProfileSurface(report, 'settings.json', () => {
    if (unknownSource) {
      return 'unknown'
    }
    for (let attempt = 1; ; attempt++) {
      try {
        return syncClaudeProfileSettings(source, target, record, options)
      } catch (error) {
        if (!(error instanceof ClaudeProfileSettingsChangedError) || attempt >= CHANGED_ATTEMPTS) {
          throw error
        }
      }
    }
  })
  const settings = report.surfaces['settings.json']
  // Hooks after the copy so entries it replaced are put back; never through a linked file.
  if (installHooks && settings !== 'failed' && settings !== 'user-owned') {
    await runClaudeProfileSurface(report, 'hooks', () => {
      if (lstatIfPresent(target)?.isSymbolicLink()) {
        return 'user-owned'
      }
      installHooks(home)
      return 'merged'
    })
  }
  return report
}

/** The System default's settings.json for one read: its object, mode and Orca theme record. */
export async function readClaudeProfileSettingsSource(
  data: ClaudeProfileSettingsSessionData,
  readThemeBeforeOrca: () => Promise<string | null | undefined>
): Promise<ClaudeProfileSettingsSource> {
  const defaultHome = resolveClaudeDefaultHome(data.userHome, data.userConfigDir)
  const path = claudeProfileSettingsPaths('', defaultHome)[0]
  let mode: number | undefined
  try {
    const info = statSync(path, { throwIfNoEntry: false })
    mode = info ? info.mode & 0o777 : undefined
  } catch (error) {
    return { input: { kind: 'unavailable', error } }
  }
  const input = readClaudeProfileObject(path)
  // The theme record matters only while Orca's theme is in the System default.
  const orcaTheme = input.kind === 'present' && input.value.theme === CLAUDE_ORCA_THEME_SETTING
  return {
    input,
    mode,
    themeBeforeOrca: orcaTheme ? await readThemeBeforeOrca().catch(() => undefined) : undefined
  }
}

/** Orca's hooks for an account folder, or null when they are off. */
export function claudeProfileHookInstaller(
  data: ClaudeProfileSettingsSessionData
): ((configDir: string) => void) | null {
  const service = data.hooks ? new ClaudeHookService() : null
  return service
    ? (configDir) => {
        // Rewrites only what differs, so a deleted script or an older CLI's plan is repaired.
        const status = service.install({ configDir, claudeVersion: data.claudeVersion })
        if (status.state !== 'installed') {
          throw new Error(status.detail ?? `Claude hooks ${status.state}`)
        }
      }
    : null
}

/** Worker side of a drain. Main sends its next account only after this one reports. */
export class ClaudeProfileSettingsSession {
  private pending: ClaudeProfileSettingsRequest | undefined
  private completedSeq = 0
  private sourceVersion: number | undefined
  private source: ClaudeProfileSettingsSource | undefined
  private closing = false
  private wake: (() => void) | undefined
  private readonly installHooks: ((configDir: string) => void) | null

  constructor(
    private readonly data: ClaudeProfileSettingsSessionData,
    private readonly deps: SessionDeps
  ) {
    this.installHooks = claudeProfileHookInstaller(data)
  }

  receive(message: ClaudeProfileSettingsSessionInput): void {
    if (message.type === 'close') {
      this.closing = true
    } else {
      this.pending = message
    }
    this.wake?.()
  }

  async run(): Promise<void> {
    while (!this.closing) {
      const next = this.pending
      if (!next) {
        this.deps.post({ type: 'drained', seq: this.completedSeq })
        await new Promise<void>((resolve) => {
          this.wake = resolve
        })
        this.wake = undefined
        continue
      }
      this.pending = undefined
      const report = await this.syncAccount(next)
      this.completedSeq = next.seq
      this.deps.post({ type: 'account', accountId: next.profile.accountId, seq: next.seq, report })
    }
  }

  private async syncAccount(request: ClaudeProfileSettingsRequest): Promise<ClaudeProfileReport> {
    if (!this.source || this.sourceVersion !== request.sourceVersion || request.priority) {
      this.source = await readClaudeProfileSettingsSource(this.data, this.deps.readThemeBeforeOrca)
      this.sourceVersion = request.sourceVersion
    }
    try {
      return await syncClaudeProfileAccountSettings(
        this.data,
        request.profile,
        this.source,
        this.installHooks,
        { background: !request.priority }
      )
    } catch (error) {
      const report = createClaudeProfileReport()
      warnClaudeProfile(report, 'settings.json', error)
      return report
    }
  }
}
