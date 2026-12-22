import { checkCopiedAddress, hasClaudeCredential } from './claude-profile-copied-address'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SETTINGS_FILES } from './claude-profile-sharing'
import { syncClaudeProfileSettings } from './claude-profile-settings'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { shareClaudeProfileHistory } from './claude-profile-history'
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
  shellCredential?: boolean
  addressOnly?: boolean
  platform?: NodeJS.Platform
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
  if (!(await checkCopiedAddress(home, args.shellCredential ?? hasClaudeCredential(process.env)))) {
    report.surfaces['settings.json'] = 'failed'
    return { outcome: 'refused', ...report }
  }
  if (args.addressOnly) {
    return { outcome: 'prepared', ...report }
  }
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
    for (const step of [
      () => shareClaudeProfileHistory({ ...shared, platform }),
      () =>
        provisionClaudeProfile({
          ...shared,
          platform,
          firstSetup,
          skipManagedHooks: args.skipManagedHooks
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
  const installHooks = args.installHooks
  await runClaudeProfileSurface(report, 'hooks', () => {
    if (!installHooks || args.skipManagedHooks) {
      return 'absent'
    }
    const status = installHooks({ configDir: home })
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
