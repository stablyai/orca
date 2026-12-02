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
  /** Increases per request; a result names the latest one sent before its settings were read. */
  seq: number
  profiles: ClaudeProfileDescriptor[]
  /** Launch requests go ahead of a full pass's remaining accounts. */
  priority: boolean
}

export type ClaudeProfileSettingsSessionInput =
  | ClaudeProfileSettingsRequest
  /** Stop touching an account; answered with `dropped` once nothing more is written to it. */
  | { type: 'drop'; accountId: string }
  /** Finish the account in progress and exit; also sent at quit. */
  | { type: 'close' }

export type ClaudeProfileSettingsSessionOutput =
  | { type: 'account'; accountId: string; seq: number; report: ClaudeProfileReport }
  | { type: 'dropped'; accountId: string }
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
  try {
    // A folder setup has not finished, or one being removed, is left to setup.
    if (
      (!options.inSetup && !existsSync(claudeProfileMarkerPath(profile))) ||
      !lstatIfPresent(home)?.isDirectory()
    ) {
      report.surfaces['settings.json'] = 'absent'
      return report
    }
    // Setup's ownership checks, so a linked or foreign folder is never written.
    prepareClaudeProfileDirectory(data.dataRoot, profile, data.userHome, data.userConfigDir)
  } catch (error) {
    report.surfaces['settings.json'] = 'failed'
    warnClaudeProfile(report, 'settings.json', error)
    return report
  }
  const defaultHome = resolveClaudeDefaultHome(data.userHome, data.userConfigDir)
  const [, target, record] = claudeProfileSettingsPaths(home, defaultHome)
  await runClaudeProfileSurface(report, 'settings.json', () => {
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
  const info = statSync(path, { throwIfNoEntry: false })
  const input = readClaudeProfileObject(path)
  // The theme record matters only while Orca's theme is in the System default.
  const orcaTheme = input.kind === 'present' && input.value.theme === CLAUDE_ORCA_THEME_SETTING
  return {
    input,
    mode: info ? info.mode & 0o777 : undefined,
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

/**
 * Worker side of a settings session: one account at a time, a result per account as it finishes,
 * and the System default re-read before the next account whenever a new request has arrived, so a
 * result always reflects settings read after the request it answers was sent.
 */
export class ClaudeProfileSettingsSession {
  /** Launch requests, first come first served; Maps keep order with O(1) updates. */
  private readonly urgent = new Map<string, ClaudeProfileDescriptor>()
  private readonly background = new Map<string, ClaudeProfileDescriptor>()
  private received = 0
  private urgentRun = 0
  private readSeq = -1
  private source: ClaudeProfileSettingsSource | null = null
  private current: string | null = null
  private readonly droppedDuringCurrent = new Set<string>()
  private closing = false
  private wake: (() => void) | null = null
  private readonly installHooks: ((configDir: string) => void) | null

  constructor(
    private readonly data: ClaudeProfileSettingsSessionData,
    private readonly deps: SessionDeps
  ) {
    this.installHooks = claudeProfileHookInstaller(data)
  }

  receive(message: ClaudeProfileSettingsSessionInput): void {
    if (message.type === 'sync') {
      this.received = message.seq
      for (const profile of message.profiles) {
        const id = profile.accountId
        if (message.priority) {
          this.background.delete(id)
          if (!this.urgent.has(id)) {
            this.urgent.set(id, profile)
          }
        } else if (!this.urgent.has(id) && !this.background.has(id)) {
          this.background.set(id, profile)
        }
      }
    } else if (message.type === 'drop') {
      this.urgent.delete(message.accountId)
      this.background.delete(message.accountId)
      if (this.current === message.accountId) {
        this.droppedDuringCurrent.add(message.accountId)
      } else {
        this.deps.post({ type: 'dropped', accountId: message.accountId })
      }
    } else {
      this.closing = true
    }
    this.wake?.()
  }

  async run(): Promise<void> {
    for (;;) {
      if (this.closing) {
        return
      }
      const next = this.next()
      if (!next) {
        this.deps.post({ type: 'drained', seq: this.received })
        await new Promise<void>((resolve) => {
          this.wake = resolve
        })
        this.wake = null
        continue
      }
      this.current = next.profile.accountId
      await this.syncAccount(next.profile, next.background)
      this.current = null
      for (const accountId of this.droppedDuringCurrent) {
        this.deps.post({ type: 'dropped', accountId })
      }
      this.droppedDuringCurrent.clear()
      // Let requests, drops and close arrive between accounts.
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }

  private next(): { profile: ClaudeProfileDescriptor; background: boolean } | null {
    // Launches go first, but every fourth account is a waiting background one, so a stream of
    // launches cannot hold a save back indefinitely.
    this.urgentRun = this.urgent.size > 0 && this.urgentRun < 3 ? this.urgentRun + 1 : 0
    const order =
      this.urgentRun > 0 || this.background.size === 0
        ? ([
            [this.urgent, false],
            [this.background, true]
          ] as const)
        : ([
            [this.background, true],
            [this.urgent, false]
          ] as const)
    for (const [queue, background] of order) {
      for (const [id, profile] of queue) {
        queue.delete(id)
        return { profile, background }
      }
    }
    return null
  }

  private async syncAccount(profile: ClaudeProfileDescriptor, background: boolean): Promise<void> {
    if (this.readSeq !== this.received || !this.source) {
      // Labelled before the read: requests that arrive later get a later read.
      this.readSeq = this.received
      this.source = await readClaudeProfileSettingsSource(this.data, this.deps.readThemeBeforeOrca)
    }
    let report: ClaudeProfileReport
    try {
      report = await syncClaudeProfileAccountSettings(
        this.data,
        profile,
        this.source,
        this.installHooks,
        { background }
      )
    } catch (error) {
      report = createClaudeProfileReport()
      warnClaudeProfile(report, 'settings.json', error)
    }
    if (!this.droppedDuringCurrent.has(profile.accountId)) {
      this.deps.post({ type: 'account', accountId: profile.accountId, seq: this.readSeq, report })
    }
  }
}
