import { ClaudeHookService } from '../../../claude/hook-service'
import { existsSync, lstatSync } from 'node:fs'
import {
  claudeProfileMarkerPath,
  prepareClaudeProfileDirectory,
  resolveClaudeDefaultHome,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import {
  ClaudeProfileSurfaceError,
  createClaudeProfileReport,
  runClaudeProfileSurface,
  warnClaudeProfile
} from '../claude-profile-report'
import {
  provisionClaudeAccountProfile,
  type ClaudeProfileSetupReport
} from './claude-profile-setup'
import { syncClaudeProfileSettings } from './claude-profile-settings'
import {
  claudeProfileSettingsPaths,
  installClaudeProfileHooks,
  withClaudeProfileSettingsLock
} from './claude-profile-settings-writers'

export type ClaudeProfileJobBase = {
  userHome: string
  userConfigDir: string | undefined
  hooks: boolean
  claudeVersion: string | undefined
}

export type ClaudeProfileJobRequest =
  | { kind: 'setup'; dataRoot: string; profile: ClaudeProfileDescriptor }
  /** Settings and hooks only, for account folders setup already prepared. */
  | { kind: 'settings'; dataRoot: string; profiles: ClaudeProfileDescriptor[] }

export type ClaudeProfileWorkerJob = ClaudeProfileJobBase & ClaudeProfileJobRequest

export async function runClaudeProfileJob(
  job: ClaudeProfileWorkerJob
): Promise<ClaudeProfileSetupReport> {
  const installHooks = job.hooks
    ? ({ configDir }: { configDir: string }) =>
        new ClaudeHookService().install({ configDir, claudeVersion: job.claudeVersion })
    : null
  if (job.kind === 'setup') {
    return provisionClaudeAccountProfile({
      dataRoot: job.dataRoot,
      profile: job.profile,
      userHome: job.userHome,
      userConfigDir: job.userConfigDir,
      installHooks
    })
  }
  const report = createClaudeProfileReport()
  const defaultHome = resolveClaudeDefaultHome(job.userHome, job.userConfigDir)
  for (const profile of job.profiles) {
    const part = createClaudeProfileReport()
    const profileHome = profile.home
    try {
      // Only folders setup finished: its marker and home are both there, so the checks below
      // create nothing and have no marker to write.
      if (!existsSync(claudeProfileMarkerPath(profile)) || !lstatSync(profileHome).isDirectory()) {
        throw new ClaudeProfileSurfaceError('invalid-profile', 'Claude profile is not set up')
      }
      // Setup's checks, so a linked or foreign folder is never written.
      prepareClaudeProfileDirectory(job.dataRoot, profile, job.userHome, job.userConfigDir)
      // One hold for both writes, so theme sync cannot land between the copy and the hooks.
      await withClaudeProfileSettingsLock(profileHome, async (assertHeld) => {
        await runClaudeProfileSurface(part, 'settings.json', async () => {
          await assertHeld()
          return syncClaudeProfileSettings(...claudeProfileSettingsPaths(profileHome, defaultHome))
        })
        // Hooks only where the copy was rewritten; the shared hook script is not re-saved per account.
        if (part.surfaces['settings.json'] !== 'synced') {
          return
        }
        await runClaudeProfileSurface(part, 'hooks', async () => {
          await assertHeld()
          return installClaudeProfileHooks(profileHome, installHooks)
        })
      })
    } catch (error) {
      warnClaudeProfile(part, 'settings.json', error)
    }
    // Name the account, so one folder's failure is not read as every folder's.
    const account = profile.accountId
    for (const [surface, outcome] of Object.entries(part.surfaces)) {
      report.surfaces[`${account}/${surface}`] = outcome
    }
    report.warnings.push(
      ...part.warnings.map((warning) => ({ ...warning, surface: `${account}/${warning.surface}` }))
    )
  }
  return { outcome: 'prepared', ...report }
}
