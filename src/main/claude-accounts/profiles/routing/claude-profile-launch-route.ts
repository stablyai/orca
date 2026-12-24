import { stat } from 'node:fs/promises'
import { CLAUDE_PROFILE_SETUP_FAILED_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeProfileDescriptor } from '../claude-profile-paths'
import { failedConfigSurfaces } from '../setup/claude-profile-history'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import type { ClaudeConfigDirRoutes } from './claude-profile-config-dirs'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'

export function unsharedMessage(report: ClaudeProfileSetupReport | null): string | undefined {
  const names = report?.switchPending ? failedConfigSurfaces(report) : []
  return names.length > 0
    ? `Can't share ${names.slice(0, 3).join(', ')} from the chosen folder.`
    : undefined
}

const LAUNCH_ROUTE_ATTEMPTS = 3

/** Check and set up the route a launch returns; a selection or folder change mid-await repeats both. */
export async function prepareClaudeLaunchRoute<T>(
  router: {
    configDirs: Pick<ClaudeConfigDirRoutes, 'account' | 'systemDefault' | 'assertUsable'>
    preparation: () => T
  },
  args: {
    route: () => ClaudeProfileDescriptor | null
    prepareProfile: (profile: ClaudeProfileDescriptor) => Promise<void>
  }
): Promise<T> {
  const { configDirs } = router
  const key = (profile: ClaudeProfileDescriptor | null): string =>
    JSON.stringify(
      profile
        ? [profile.accountId, configDirs.account(profile.accountId)]
        : [null, configDirs.systemDefault()]
    )
  for (let attempt = 0; attempt < LAUNCH_ROUTE_ATTEMPTS; attempt++) {
    const profile = args.route()
    const checked = key(profile)
    await configDirs.assertUsable(profile?.accountId ?? null)
    // A failure only counts for the route that is still selected afterwards.
    const failure = profile
      ? await args.prepareProfile(profile).then(
          () => null,
          (error: unknown) => ({ error })
        )
      : null
    // Same tick as the check, so the returned route is the one validated and set up.
    if (key(args.route()) === checked) {
      if (failure) {
        throw failure.error
      }
      return router.preparation()
    }
  }
  throw claudeProfileSetupFailed()
}

export async function prepareClaudeAccount(args: {
  profile: ClaudeProfileDescriptor
  onlyIfExisting: boolean
  waitRemoval: () => Promise<void> | undefined
  setUp: () => Promise<ClaudeProfileSetupReport>
}): Promise<string> {
  if (args.onlyIfExisting) {
    await args.waitRemoval()?.catch(() => {})
    if (!(await stat(args.profile.home).catch(() => null))?.isDirectory()) {
      return args.profile.home
    }
  }
  const report = await args.setUp().catch(() => null)
  // A repoint saves a folder choice, so it must not succeed while the old folder's links remain.
  if (report?.outcome !== 'prepared' || (args.onlyIfExisting && report.switchPending)) {
    throw new Error(unsharedMessage(report) ?? CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
  }
  return args.profile.home
}
