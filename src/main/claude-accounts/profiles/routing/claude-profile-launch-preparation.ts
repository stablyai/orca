import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { CLAUDE_PROFILE_SETUP_FAILED_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { failedConfigSurfaces } from '../setup/claude-profile-history'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'
import type { ClaudeConfigDirRoutes } from './claude-profile-config-dirs'

/** Names what a folder switch could not share, so the user can fix that item. */
function unsharedMessage(report: ClaudeProfileSetupReport | null): string | undefined {
  const names = report?.switchPending ? failedConfigSurfaces(report) : []
  return names.length > 0
    ? `Can't share ${names.slice(0, 3).join(', ')} from the chosen folder.`
    : undefined
}

/** First construction requires setup; a prepared profile keeps its existing bounded refresh behavior. */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setUp: (profile: ClaudeProfileDescriptor) => Promise<ClaudeProfileSetupReport>,
  waitMs = 5_000,
  /** A new config folder must be shared from before launch, not after. */
  sourceChanged = false
): Promise<void> {
  if (
    sourceChanged ||
    !isDirectory(profile.home) ||
    !existsSync(claudeProfileMarkerPath(profile))
  ) {
    const report = await setUp(profile).catch(() => null)
    // A usable profile still holding links into its old folder has not finished switching.
    if (report?.outcome !== 'prepared' || report.switchPending) {
      throw claudeProfileSetupFailed(unsharedMessage(report))
    }
    return
  }
  const refresh = setUp(profile).catch((error: unknown) => {
    console.warn('[claude-profile] Account refresh failed:', error)
  })
  await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, waitMs).unref())])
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
    if (profile) {
      await args.prepareProfile(profile)
    }
    // Same tick as the check, so the returned route is the one validated and set up.
    if (key(args.route()) === checked) {
      return router.preparation()
    }
  }
  throw claudeProfileSetupFailed()
}

/** Serialize account removal against in-flight setup and concurrent removals for the same account. */
export function createAccountRemovalLock() {
  const removals = new Map<string, Promise<void>>()
  const generations = new Map<string, number>()
  return {
    wait: (accountId: string): Promise<void> | undefined => removals.get(accountId),
    generation: (accountId: string): number => generations.get(accountId) ?? 0,
    async remove(
      dataRoot: string,
      accountId: string,
      setups: ReadonlyMap<string, Promise<unknown>>,
      homesCache: { invalidateAccountHomes: () => void }
    ): Promise<void> {
      generations.set(accountId, (generations.get(accountId) ?? 0) + 1)
      const previous = removals.get(accountId)
      const pendingSetup = setups.get(accountId)
      const run = (async () => {
        await previous?.catch(() => {})
        await pendingSetup?.catch(() => {})
        try {
          await removeClaudeAccountFolder(dataRoot, accountId)
        } finally {
          homesCache.invalidateAccountHomes()
        }
      })()
      removals.set(accountId, run)
      try {
        await run
      } finally {
        if (removals.get(accountId) === run) {
          removals.delete(accountId)
        }
      }
    }
  }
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

export async function runClaudeAccountSetup(args: {
  dataRoot: string
  profile: ClaudeProfileDescriptor
  onlyIfExisting: boolean
  waitRemoval: () => Promise<void> | undefined
  wasCancelled?: () => boolean
  envReady: Promise<unknown>
  runWorker: () => Promise<ClaudeProfileSetupReport>
  invalidateAccountHomes: () => void
}): Promise<ClaudeProfileSetupReport> {
  await args.waitRemoval()?.catch(() => {})
  if (args.wasCancelled?.()) {
    return { outcome: 'refused', surfaces: {}, warnings: [] }
  }
  if (args.onlyIfExisting && !(await stat(args.profile.home).catch(() => null))?.isDirectory()) {
    return { outcome: 'prepared', surfaces: {}, warnings: [] }
  }
  await args.envReady
  if (args.wasCancelled?.()) {
    return { outcome: 'refused', surfaces: {}, warnings: [] }
  }
  try {
    const report = await args.runWorker()
    if (report.outcome === 'prepared') {
      await getClaudeAgentViewService(args.dataRoot).prepareProfile(args.profile.home)
    }
    if (report.outcome === 'refused' || report.warnings.length > 0) {
      console.warn('[claude-profile] Account setup was incomplete:', report)
    }
    return report
  } finally {
    args.invalidateAccountHomes()
  }
}
