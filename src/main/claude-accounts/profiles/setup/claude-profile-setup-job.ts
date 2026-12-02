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
  type ClaudeProfileHookInstaller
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

/** Hooks for one pass: the shared hook files are written by the first install only. */
function passHooks(claudeVersion: string | undefined): {
  install: ClaudeProfileHookInstaller
  installed: (configDir: string) => boolean
} {
  const service = new ClaudeHookService()
  let shared: ReturnType<ClaudeHookService['installSharedFiles']> | undefined
  return {
    install: ({ configDir }) => {
      shared ??= service.installSharedFiles()
      return service.install({ configDir, claudeVersion, sharedFiles: shared })
    },
    installed: (configDir) => service.getStatus({ configDir, claudeVersion }).state === 'installed'
  }
}

export async function runClaudeProfileJob(
  job: ClaudeProfileWorkerJob
): Promise<ClaudeProfileSetupReport> {
  const hooks = job.hooks ? passHooks(job.claudeVersion) : null
  if (job.kind === 'setup') {
    return provisionClaudeAccountProfile({
      dataRoot: job.dataRoot,
      profile: job.profile,
      userHome: job.userHome,
      userConfigDir: job.userConfigDir,
      // Settings and hooks follow in a settings job, in turn with Orca's other settings writers.
      installHooks: null,
      syncSettings: false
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
      await runClaudeProfileSurface(part, 'settings.json', () => {
        const synced = syncClaudeProfileSettings(
          ...claudeProfileSettingsPaths(profileHome, defaultHome)
        )
        report.settingsSources = { ...report.settingsSources, [profileHome]: synced.source }
        return synced.outcome
      })
      // A rewritten copy may have replaced Orca's hooks; an unchanged one may still lack them
      // after a failed install or with hooks newly turned on.
      if (
        hooks &&
        part.surfaces['settings.json'] !== 'failed' &&
        (part.surfaces['settings.json'] === 'synced' || !hooks.installed(profileHome))
      ) {
        await runClaudeProfileSurface(part, 'hooks', () =>
          installClaudeProfileHooks(profileHome, hooks.install)
        )
      }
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
