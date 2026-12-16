import { access, lstat } from 'node:fs/promises'
import { removeClaudeAccountFolder } from '../../sign-in/claude-account-folder'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { claudeProfileMissing, claudeProfileSetupFailed } from './claude-profile-launch-errors'

/** Whether `home` is a real folder, read off the main thread's event loop. */
export async function isClaudeProfileHomeDirectory(home: string): Promise<boolean> {
  const stats = await lstat(home).catch(() => null)
  return stats?.isDirectory() ?? false
}

async function isPreparedClaudeProfile(profile: ClaudeProfileDescriptor): Promise<boolean> {
  if (!(await isClaudeProfileHomeDirectory(profile.home))) {
    return false
  }
  return access(claudeProfileMarkerPath(profile)).then(
    () => true,
    () => false
  )
}

/** First construction requires setup; a prepared profile keeps its existing bounded refresh behavior. */
export async function prepareClaudeProfileForLaunch(
  profile: ClaudeProfileDescriptor,
  setUp: (profile: ClaudeProfileDescriptor) => Promise<ClaudeProfileSetupReport>,
  waitMs = 5_000,
  removed: () => boolean = () => false
): Promise<void> {
  const prepared = await isPreparedClaudeProfile(profile)
  // Removal may start during the check, before setup registers: setting up would recreate it.
  if (removed()) {
    throw claudeProfileMissing()
  }
  if (!prepared) {
    const report = await setUp(profile).catch(() => null)
    if (report?.outcome !== 'prepared') {
      throw claudeProfileSetupFailed()
    }
  } else {
    const refresh = setUp(profile).catch((error: unknown) => {
      console.warn('[claude-profile] Account refresh failed:', error)
    })
    await Promise.race([refresh, new Promise((resolve) => setTimeout(resolve, waitMs).unref())])
  }
  // A removal that began during setup deletes the folder once setup ends: don't launch on it.
  if (removed()) {
    throw claudeProfileMissing()
  }
}

/** Serialize account removal against in-flight setup and concurrent removals for the same account. */
export function createAccountRemovalLock() {
  const removals = new Map<string, Promise<void>>()
  const started = new Map<string, number>()
  const removalCount = (accountId: string): number => started.get(accountId) ?? 0
  return {
    wait: (accountId: string): Promise<void> | undefined => removals.get(accountId),
    /** Whether a removal of `accountId` was running when this was asked, or has started since. */
    removedSince(accountId: string): () => boolean {
      const [running, before] = [removals.has(accountId), removalCount(accountId)]
      return () => running || removalCount(accountId) !== before
    },
    async remove(
      dataRoot: string,
      accountId: string,
      setups: ReadonlyMap<string, Promise<unknown>>,
      homesCache: { invalidateAccountHomes: () => void }
    ): Promise<void> {
      started.set(accountId, removalCount(accountId) + 1)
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
