import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { SETTINGS_FILES } from './claude-profile-sharing'
import { syncClaudeProfileSettings } from './claude-profile-settings'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { shareClaudeProfileHistory } from './claude-profile-history'
import { separateClaudeProfileHistory } from './claude-profile-history-separation'
import {
  claudeProfileMarkerPath,
  resolveClaudeDefaultHome,
  prepareClaudeProfileDirectory,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import { provisionClaudeProfile } from './claude-profile-provisioning'
import {
  ClaudeProfileSurfaceError,
  createClaudeProfileReport,
  runClaudeProfileSurface,
  warnClaudeProfile,
  type ClaudeProfileReport
} from '../claude-profile-report'

/** `refused` means ownership validation failed before any writes, or a separate history could not
 *  be separated. */
export type ClaudeProfileSetupReport = ClaudeProfileReport & { outcome: 'refused' | 'prepared' }

/** Run on the execution host; WSL profiles must be set up inside the guest. */
export async function provisionClaudeAccountProfile(args: {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  /** The user's own CLAUDE_CONFIG_DIR; defaults to `~/.claude`. */
  userConfigDir?: string
  /** Runs after settings are copied so hook entries survive; null disables installation. */
  installHooks: ((target: { configDir: string }) => Promise<AgentHookInstallStatus>) | null
  skipManagedHooks?: boolean
  resumeHooksOnly?: boolean
  platform?: NodeJS.Platform
  /** Keep the account's conversations in its own folder instead of System default's. */
  historyIsolated?: boolean
}): Promise<ClaudeProfileSetupReport> {
  const platform = args.platform ?? process.platform
  const report = createClaudeProfileReport()
  let markSetUp: () => void
  try {
    if (args.profile.target.runtime === 'wsl' && platform === 'win32') {
      throw new ClaudeProfileSurfaceError('invalid-profile', 'WSL profiles are set up in the guest')
    }
    if (
      args.resumeHooksOnly &&
      (!existsSync(claudeProfileMarkerPath(args.profile)) || !existsSync(args.profile.home))
    ) {
      throw new ClaudeProfileSurfaceError('invalid-profile', 'Claude profile is no longer prepared')
    }
    markSetUp = prepareClaudeProfileDirectory(
      args.dataRoot,
      args.profile,
      args.userHome,
      args.userConfigDir
    )
  } catch (error) {
    report.surfaces.profile = 'failed'
    warnClaudeProfile(report, 'profile', error)
    return { outcome: 'refused', ...report }
  }
  const home = args.profile.home
  const shared = { profileHome: home, userHome: args.userHome, userConfigDir: args.userConfigDir }
  if (args.resumeHooksOnly) {
    const defaultHome = resolveClaudeDefaultHome(args.userHome, args.userConfigDir)
    for (const name of SETTINGS_FILES) {
      await runClaudeProfileSurface(report, name, () =>
        syncClaudeProfileSettings(
          join(defaultHome, name),
          join(home, name),
          join(dirname(home), name.replace('.json', '-sync.json')),
          'resume'
        )
      )
    }
  } else {
    const firstSetup = !existsSync(claudeProfileMarkerPath(args.profile))
    let separated = !args.historyIsolated
    try {
      const history = args.historyIsolated
        ? await separateClaudeProfileHistory(shared)
        : await shareClaudeProfileHistory({ ...shared, platform })
      Object.assign(report.surfaces, history.surfaces)
      report.warnings.push(...history.warnings)
      separated ||= !Object.values(history.surfaces).includes('failed')
    } catch (error) {
      warnClaudeProfile(report, 'profile', error)
    }
    if (!separated) {
      // Why: without the marker the next launch sets up again and refuses, instead of running on
      // history that is still shared.
      await rm(claudeProfileMarkerPath(args.profile), { force: true })
      return { outcome: 'refused', ...report }
    }
    try {
      const part = await provisionClaudeProfile({
        ...shared,
        platform,
        firstSetup,
        skipManagedHooks: args.skipManagedHooks
      })
      Object.assign(report.surfaces, part.surfaces)
      report.warnings.push(...part.warnings)
    } catch (error) {
      warnClaudeProfile(report, 'profile', error)
    }
  }
  const installHooks = args.installHooks
  await runClaudeProfileSurface(report, 'hooks', async () => {
    if (!installHooks || args.skipManagedHooks) {
      return 'absent'
    }
    const status = await installHooks({ configDir: home })
    if (status.state !== 'installed') {
      throw new Error(status.detail ?? `Claude hooks ${status.state}`)
    }
    return 'merged'
  })
  // Mark last so interrupted setup is retried before the next launch.
  if (!args.resumeHooksOnly) {
    markSetUp()
  }
  return { outcome: 'prepared', ...report }
}
