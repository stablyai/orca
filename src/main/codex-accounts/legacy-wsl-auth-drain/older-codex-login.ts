import {
  compareCodexAuthFreshness,
  readCodexAuthIdentity
} from '../credentials/codex-auth-identity'
import { hasStoredCodexSubscription } from '../credentials/managed-codex-auth-readiness'
import type { WslCodexAuthRead } from '../runtime-home/wsl/wsl-codex-auth-batch-reader'

export type CodexHomeLogin = { linuxPath: string; read: WslCodexAuthRead }

/**
 * Whether a home would still hold an older copy of the old home's login after `updatedHome` gets
 * it. A copy that can't be compared counts as older.
 */
export function leavesOlderCodexLogin(
  oldHomeLogin: string,
  updatedHome: string | undefined,
  homes: readonly CodexHomeLogin[]
): boolean {
  const account = readCodexAuthIdentity(oldHomeLogin)?.providerAccountId
  return homes.some(({ linuxPath, read }) => {
    if (read.kind !== 'present' || !hasStoredCodexSubscription(read.contents)) {
      return false
    }
    const homeAccount = readCodexAuthIdentity(read.contents)?.providerAccountId
    if (account && homeAccount && account !== homeAccount) {
      return false
    }
    const freshness = compareCodexAuthFreshness(oldHomeLogin, read.contents)
    return freshness === null || (freshness === 1 && linuxPath !== updatedHome)
  })
}
