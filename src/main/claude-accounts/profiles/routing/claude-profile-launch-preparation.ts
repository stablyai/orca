import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { dirname, join } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import {
  CLAUDE_BOUND_POINTER_REFUSED,
  claudeBoundPointerPath,
  claudeProfileMarkerPath,
  type ClaudeProfileDescriptor
} from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import {
  claudeAccountBindingUnavailable,
  claudeProfileSetupFailed
} from './claude-profile-launch-errors'
import { isDirectory } from '../claude-profile-homes'
import { CLAUDE_PROFILE_SETUP_FAILED_MESSAGE } from '../../../../shared/agent-accounts/claude/claude-profile-routing'

/** First construction requires setup; a prepared profile keeps its existing bounded refresh behavior. */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setUp: (profile: ClaudeProfileDescriptor) => Promise<ClaudeProfileSetupReport>,
  waitMs = 5_000
): Promise<void> {
  if (!isDirectory(profile.home) || !existsSync(claudeProfileMarkerPath(profile))) {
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

/** Drops the setup marker now and again once any running setup ends, which may write it back, so
 *  the next launch takes the strict path. */
export async function invalidateProfileSetup(
  profile: ClaudeProfileDescriptor,
  setups: ReadonlyMap<string, Promise<unknown>>
): Promise<void> {
  await rm(claudeProfileMarkerPath(profile), { force: true })
  await setups.get(profile.accountId)?.catch(() => undefined)
  await rm(claudeProfileMarkerPath(profile), { force: true })
}

/** Strict prepares run one at a time per account, and other prepares and launches wait for them,
 *  so none trusts a marker a strict prepare is about to drop. */
export function createStrictPrepareLock() {
  const runs = new Map<string, Promise<unknown>>()
  /** Runs a launch's own setup check after strict prepares. One that starts meanwhile may drop the
   *  marker the check trusted, so the launch waits for it and fails with it. */
  async function guard<T>(accountId: string, task: () => Promise<T>): Promise<T> {
    await runs.get(accountId)?.catch(() => undefined)
    const result = await task()
    for (let run = runs.get(accountId); run;) {
      await run
      const next = runs.get(accountId)
      run = next === run ? undefined : next
    }
    return result
  }
  return {
    guard,
    /** strict first drops the earlier setup's marker; setup must end prepared either way. */
    async prepare(
      profile: ClaudeProfileDescriptor,
      strict: boolean,
      setups: ReadonlyMap<string, Promise<unknown>>,
      setUp: (profile: ClaudeProfileDescriptor) => Promise<ClaudeProfileSetupReport>
    ): Promise<string> {
      const { accountId } = profile
      const prepared = async () => {
        const report = await setUp(profile).catch(() => null)
        if (report?.outcome !== 'prepared') {
          throw new Error(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
        }
        return profile.home
      }
      if (!strict) {
        return guard(accountId, prepared)
      }
      const previous = runs.get(accountId)
      // Open bound terminals refuse `claude` until this setup succeeds, then get the home back.
      const bound = claudeBoundPointerPath(dirname(dirname(profile.home)), accountId)
      const run = (async () => {
        await previous?.catch(() => undefined)
        const pointed = existsSync(bound)
        if (pointed) {
          writeFileAtomically(bound, CLAUDE_BOUND_POINTER_REFUSED, { mode: 0o600 })
        }
        await invalidateProfileSetup(profile, setups)
        const home = await prepared()
        if (pointed) {
          writeFileAtomically(bound, home, { mode: 0o600 })
        }
        return home
      })()
      runs.set(accountId, run)
      try {
        return await run
      } finally {
        if (runs.get(accountId) === run) {
          runs.delete(accountId)
        }
      }
    }
  }
}

/** Serialize account removal against in-flight setup and concurrent removals for the same account. */
export function createAccountRemovalLock(isSaved: (accountId: string) => boolean) {
  const removals = new Map<string, Promise<void>>()
  return {
    /** Waits for a pending removal and throws if it removed the account; a failed one keeps it. */
    async settle(accountId: string): Promise<void> {
      const removal = removals.get(accountId)
      if (!removal) {
        return
      }
      await removal.catch(() => {})
      if (!isSaved(accountId)) {
        throw claudeAccountBindingUnavailable()
      }
    },
    async remove(
      dataRoot: string,
      accountId: string,
      setups: ReadonlyMap<string, Promise<unknown>>,
      homesCache: { invalidateAccountHomes: () => void },
      onDeleted?: () => void
    ): Promise<void> {
      const previous = removals.get(accountId)
      const pendingSetup = setups.get(accountId)
      const run = (async () => {
        await previous?.catch(() => {})
        await pendingSetup?.catch(() => {})
        try {
          await removeClaudeAccountFolder(dataRoot, accountId)
          // Open terminals of projects bound to it refuse `claude` instead of recreating it.
          const bound = claudeBoundPointerPath(join(dataRoot, 'claude-profiles'), accountId)
          if (existsSync(bound)) {
            writeFileAtomically(bound, CLAUDE_BOUND_POINTER_REFUSED, { mode: 0o600 })
          }
          // Inside the lock, so a waiting setup sees the account gone and never recreates its folder.
          onDeleted?.()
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
