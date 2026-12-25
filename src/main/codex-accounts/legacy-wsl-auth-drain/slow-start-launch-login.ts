import {
  compareCodexAuthFreshness,
  readCodexAuthIdentity
} from '../credentials/codex-auth-identity'
import type { WslCodexAuthRead } from '../runtime-home/wsl/wsl-codex-auth-batch-reader'

export type LoginRead = { linuxPath: string; read: WslCodexAuthRead }

/**
 * Throws unless the launch home is known to be signed out, on another account, or at least as fresh
 * as the old home's login. Only a launch past the inspect's normal limit asks: those were refused.
 */
export function refuseOlderLaunchLogin(args: {
  oldLogin: string
  launchHome: string | undefined
  /** The home the drain just brought up to date, if any. */
  updatedHome: string | undefined
  /** Every home's login before that. */
  reads: readonly LoginRead[]
}): void {
  const read = args.reads.find(({ linuxPath }) => linuxPath === args.launchHome)?.read
  if (read?.kind === 'missing') {
    return
  }
  if (read?.kind === 'present') {
    const oldAccount = readCodexAuthIdentity(args.oldLogin)?.providerAccountId
    const launchAccount = readCodexAuthIdentity(read.contents)?.providerAccountId
    if (oldAccount && launchAccount && oldAccount !== launchAccount) {
      return
    }
    const freshness = compareCodexAuthFreshness(args.oldLogin, read.contents)
    if (freshness !== null && (freshness < 1 || args.launchHome === args.updatedHome)) {
      return
    }
  }
  throw new Error('Orca could not confirm this terminal has your latest Codex login. Try again.')
}
