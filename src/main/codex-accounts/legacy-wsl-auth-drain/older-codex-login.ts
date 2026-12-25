import {
  compareCodexAuthFreshness,
  readCodexAuthIdentity
} from '../credentials/codex-auth-identity'
import {
  hasStoredCodexSubscription,
  mayHoldCodexSubscription
} from '../credentials/managed-codex-auth-readiness'
import type { WslCodexAuthRead } from '../runtime-home/wsl/wsl-codex-auth-batch-reader'

export type CodexHomeLogin = { linuxPath: string; read: WslCodexAuthRead }

/**
 * Whether a home would still hold an older copy of the old home's login after `updatedHome` gets
 * it. A copy that can't be told apart by age counts as older, as does replacing one with half a login.
 */
export function leavesOlderCodexLogin(
  oldHomeLogin: string,
  updatedHome: string | undefined,
  homes: readonly CodexHomeLogin[]
): boolean {
  if (updatedHome && !hasStoredCodexSubscription(oldHomeLogin)) {
    return true
  }
  if (!mayHoldCodexSubscription(oldHomeLogin)) {
    return false
  }
  const account = readCodexAuthIdentity(oldHomeLogin)?.providerAccountId
  return homes.some(({ linuxPath, read }) => {
    if (read.kind !== 'present' || !mayHoldCodexSubscription(read.contents)) {
      return false
    }
    const homeAccount = readCodexAuthIdentity(read.contents)?.providerAccountId
    if (account && homeAccount && account !== homeAccount) {
      // Someone signed in to another account there since, which the drain would overwrite.
      return linuxPath === updatedHome
    }
    const freshness = compareCodexAuthFreshness(oldHomeLogin, read.contents)
    return freshness === 1
      ? linuxPath !== updatedHome
      : freshness === null || (freshness === 0 && read.contents !== oldHomeLogin)
  })
}
