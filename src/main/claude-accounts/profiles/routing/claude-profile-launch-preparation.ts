import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { CLAUDE_PROFILE_SETUP_FAILED_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { claudeProfileSetupFailed } from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'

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
    if (report?.outcome !== 'prepared') {
      throw claudeProfileSetupFailed()
    }
    return
  }
  const refresh = setUp(profile).catch((error: unknown) => {
    console.warn('[claude-profile] Account refresh failed:', error)
  })
  await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, waitMs).unref())])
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
  if (report?.outcome !== 'prepared') {
    throw new Error(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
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
