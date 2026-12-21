import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { privateProfileFiles, SETTINGS_FILES } from './claude-profile-sharing'
import { syncClaudeProfileSettings } from './claude-profile-settings'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { shareClaudeProfileHistory } from './claude-profile-history'
import {
  CLAUDE_PROFILE_CLEANUP_VERSION,
  claudeProfileMarkerPath,
  resolveClaudeDefaultHome,
  prepareClaudeProfileDirectory,
  type ClaudeProfileDescriptor,
  type PreparedClaudeProfile
} from '../claude-profile-paths'
import { provisionClaudeProfile } from './claude-profile-provisioning'
import {
  ClaudeProfileSurfaceError,
  createClaudeProfileReport,
  runClaudeProfileSurface,
  warnClaudeProfile,
  type ClaudeProfileReport
} from '../claude-profile-report'
import * as cleanup from './claude-profile-cleanup-tx'

/** `refused` means ownership validation failed before any writes. */
export type ClaudeProfileSetupReport = ClaudeProfileReport & { outcome: 'refused' | 'prepared' }

/** Run on the execution host; WSL profiles must be set up inside the guest. */
export async function provisionClaudeAccountProfile(args: {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  userHome: string
  /** The user's own CLAUDE_CONFIG_DIR; defaults to `~/.claude`. */
  userConfigDir?: string
  /** Runs after settings are copied so hook entries survive; null disables installation. */
  installHooks: ((target: { configDir: string }) => AgentHookInstallStatus) | null
  skipManagedHooks?: boolean
  resumeHooksOnly?: boolean
  platform?: NodeJS.Platform
  cleanup?: cleanup.CleanupOptions
}): Promise<ClaudeProfileSetupReport> {
  const platform = args.platform ?? process.platform
  const report = createClaudeProfileReport()
  let prepared: PreparedClaudeProfile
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
    prepared = prepareClaudeProfileDirectory(
      args.dataRoot,
      args.profile,
      args.userHome,
      args.userConfigDir
    )
    if (args.resumeHooksOnly && prepared.eligibleForCleanup) {
      throw new ClaudeProfileSurfaceError('locked', 'Cleanup pending')
    }
  } catch (error) {
    report.surfaces.profile = 'failed'
    warnClaudeProfile(report, 'profile', error)
    return { outcome: 'refused', ...report }
  }
  const home = args.profile.home
  const defaultHome = resolveClaudeDefaultHome(args.userHome, args.userConfigDir)
  const shared = { profileHome: home, userHome: args.userHome, userConfigDir: args.userConfigDir }
  const installHooks = args.installHooks
  const runHooks = (hooksBlocked: boolean) =>
    runClaudeProfileSurface(report, 'hooks', () => {
      if (hooksBlocked) {
        throw new ClaudeProfileSurfaceError('locked', 'Claude settings cleanup is incomplete')
      }
      if (!installHooks || args.skipManagedHooks) {
        return 'absent'
      }
      const status = installHooks({ configDir: home })
      if (status.state !== 'installed') {
        throw new Error(status.detail ?? `Claude hooks ${status.state}`)
      }
      return 'merged'
    })
  const runProvision = async (skipSettingsSurfaces?: Set<string>) => {
    for (const step of [
      () => shareClaudeProfileHistory({ ...shared, platform }),
      () =>
        provisionClaudeProfile({
          ...shared,
          platform,
          firstSetup: prepared.firstSetup,
          skipManagedHooks: args.skipManagedHooks,
          skipSettingsSurfaces
        })
    ]) {
      try {
        const part = await step()
        Object.assign(report.surfaces, part.surfaces)
        report.warnings.push(...part.warnings)
      } catch (error) {
        warnClaudeProfile(report, 'profile', error)
      }
    }
  }
  if (args.resumeHooksOnly) {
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
    await runHooks(false)
  } else if (prepared.eligibleForCleanup) {
    const isPriv = privateProfileFiles(defaultHome, [join(args.userHome, '.claude.json')])
    await cleanup.runLegacySettingsCleanup(
      args.profile,
      defaultHome,
      Boolean(args.skipManagedHooks),
      isPriv,
      report,
      args.cleanup,
      async (res) => {
        if (res.homeLost) {
          return
        }
        await runProvision(new Set([...res.handled, ...res.blocked]))
        await runHooks(!res.allDone)
      }
    )
  } else {
    await runProvision()
    await runHooks(false)
    // Mark last so interrupted setup is retried before the next launch.
    if (prepared.firstSetup) {
      prepared.markSetUp(CLAUDE_PROFILE_CLEANUP_VERSION)
    }
  }
  return { outcome: 'prepared', ...report }
}
