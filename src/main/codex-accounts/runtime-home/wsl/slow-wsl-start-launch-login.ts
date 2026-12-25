import {
  codexAuthMatchesSystemDefaultIdentity,
  compareCodexAuthFreshness
} from '../../credentials/codex-auth-identity'
import type { CodexReadBackMatch } from '../runtime-home-service-types'
import type { WslCodexAuthRead } from './wsl-codex-auth-batch-reader'

/**
 * Throws when the launch would start on an older login than the old home holds and the drain won't
 * bring it up to date. Only a launch past the inspect's normal limit asks: those used to be refused.
 */
export function refuseOlderLaunchLogin(args: {
  runtimeAuthContents: string
  launchHomeLinuxPath: string | undefined
  match: CodexReadBackMatch
  /** `accountId` null is the system home; `reads` is in the same order. */
  homes: readonly { accountId: string | null; linuxPath: string }[]
  reads: readonly WslCodexAuthRead[]
}): void {
  const index = args.homes.findIndex(({ linuxPath }) => linuxPath === args.launchHomeLinuxPath)
  const read = args.reads[index]
  if (
    read?.kind !== 'present' ||
    !codexAuthMatchesSystemDefaultIdentity(args.runtimeAuthContents, read.contents)
  ) {
    return
  }
  const { accountId } = args.homes[index]!
  const isDestination =
    args.match.kind === 'matched'
      ? args.match.account.id === accountId
      : args.match.kind === 'none' && accountId === null
  const freshness = compareCodexAuthFreshness(args.runtimeAuthContents, read.contents)
  if (freshness === null || (freshness === 1 && !isDestination)) {
    throw new Error('Legacy WSL auth drain cannot update the login this terminal would use')
  }
}
