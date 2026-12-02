import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { resolveClaudeCommandAsync } from '../../../codex-cli/command'
import { access, lstat } from 'node:fs/promises'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { openClaudeProfileSettingsSessionInWorker } from '../setup/claude-profile-setup-worker'
import type { ClaudeProfileRouterSettings } from './claude-profile-router'
import { ClaudeProfileSettingsPropagation } from './claude-profile-settings-propagation'
import type { ClaudeProfileSettingsResult } from './claude-profile-settings-waiters'

/** Settings propagation for the router's host accounts and System default. */
export function createClaudeProfileSettingsPropagation(
  router: {
    readonly userHome: string
    userConfigDir: () => string | undefined
  },
  args: {
    getSettings: () => ClaudeProfileRouterSettings
    dataRoot: string
    openSettingsSession?: typeof openClaudeProfileSettingsSessionInWorker
  },
  ready: Promise<unknown>,
  describe: (accountId: string) => ClaudeProfileDescriptor
): ClaudeProfileSettingsPropagation {
  return new ClaudeProfileSettingsPropagation({
    ready,
    dataRoot: args.dataRoot,
    userHome: () => router.userHome,
    userConfigDir: () => router.userConfigDir(),
    accountIds: () =>
      args
        .getSettings()
        .claudeManagedAccounts.filter((account) => account.managedAuthRuntime !== 'wsl')
        .map((account) => account.id),
    describe,
    hooksEnabled: () => isAgentStatusHooksEnabledForAgent(args.getSettings(), 'claude'),
    claudeVersion: async () =>
      (await probeRecentClaudeCliVersion(await resolveClaudeCommandAsync())) ?? undefined,
    openSession: args.openSettingsSession ?? openClaudeProfileSettingsSessionInWorker
  })
}

export function logSettingsResult(result: ClaudeProfileSettingsResult): void {
  if (!result || result.warnings.length > 0) {
    console.warn('[claude-profile] Account settings sync was incomplete:', result)
  }
}

function addSettingsResult(
  report: ClaudeProfileSetupReport,
  result: ClaudeProfileSettingsResult
): void {
  if (!result) {
    report.warnings.push({
      surface: 'settings.json',
      code: 'failed',
      detail: 'Account settings were not synced'
    })
    return
  }
  Object.assign(report.surfaces, result.surfaces)
  report.warnings.push(...result.warnings)
}

/** Account setup in the worker; a new folder also gets its settings and hooks before it is used. */
export async function runClaudeProfileAccountSetup(
  settings: ClaudeProfileSettingsPropagation,
  profile: ClaudeProfileDescriptor,
  dataRoot: string,
  run: () => Promise<ClaudeProfileSetupReport>
): Promise<ClaudeProfileSetupReport> {
  // As launch preparation decides: a missing home or marker means setup builds the folder.
  const prepared = await Promise.all([
    access(claudeProfileMarkerPath(profile)),
    lstat(profile.home).then((info) => {
      if (!info.isDirectory()) {
        throw new Error('not a directory')
      }
    })
  ]).then(
    () => true,
    () => false
  )
  const firstSetup = !prepared
  const report = await run()
  if (report.outcome === 'prepared' && firstSetup) {
    // Setup leaves settings.json and hooks to the settings worker, in turn with other writers.
    addSettingsResult(report, await settings.sync(profile))
  }
  if (report.outcome === 'prepared') {
    await getClaudeAgentViewService(dataRoot).prepareProfile(profile.home)
  }
  if (report.outcome === 'refused' || report.warnings.length > 0) {
    console.warn('[claude-profile] Account setup was incomplete:', report)
  }
  return report
}

/** A refresh that does not delay its caller; hooks follow a newly enabled setting this way. */
export function refreshClaudeProfileInBackground(
  setUp: Promise<ClaudeProfileSetupReport>,
  settings: ClaudeProfileSettingsPropagation | false,
  profile: ClaudeProfileDescriptor
): void {
  setUp
    .then(async (report) => {
      if (settings && report.outcome === 'prepared') {
        await syncSettingsAfterSetUp(report, settings, profile, false)
      }
    })
    .catch((error: unknown) => {
      console.warn('[claude-profile] Account setup failed:', error)
    })
}

/** Settings for a folder setup just refreshed; first setup already synced them. */
export async function syncSettingsAfterSetUp(
  report: ClaudeProfileSetupReport,
  settings: ClaudeProfileSettingsPropagation,
  profile: ClaudeProfileDescriptor,
  priority = true
): Promise<void> {
  if (!report.surfaces['settings.json']) {
    logSettingsResult(await settings.sync(profile, priority))
  }
}
