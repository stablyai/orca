import { basename, dirname } from 'node:path'
import { ClaudeHookService } from '../../../claude/hook-service'
import { resolveClaudeDefaultHome, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import {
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
  | { kind: 'settings'; profileHomes: string[] }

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
  for (const profileHome of job.profileHomes) {
    const part = createClaudeProfileReport()
    // One hold for both writes, so theme sync cannot land between the copy and the hooks.
    await withClaudeProfileSettingsLock(profileHome, async () => {
      await runClaudeProfileSurface(part, 'settings.json', () =>
        syncClaudeProfileSettings(...claudeProfileSettingsPaths(profileHome, defaultHome))
      )
      await runClaudeProfileSurface(part, 'hooks', () =>
        installClaudeProfileHooks(profileHome, installHooks)
      )
    }).catch((error: unknown) => warnClaudeProfile(part, 'settings.json', error))
    // Name the account, so one folder's failure is not read as every folder's.
    const account = basename(dirname(profileHome))
    for (const [surface, outcome] of Object.entries(part.surfaces)) {
      report.surfaces[`${account}/${surface}`] = outcome
    }
    report.warnings.push(
      ...part.warnings.map((warning) => ({ ...warning, surface: `${account}/${warning.surface}` }))
    )
  }
  return { outcome: 'prepared', ...report }
}
