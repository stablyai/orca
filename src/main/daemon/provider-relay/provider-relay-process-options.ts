import {
  claudeChildClosePolicy,
  claudeChildCloseProven
} from '../../claude/child-process/claude-child-exit-proof-ladder'
import { rootOnlyProviderClosePolicy } from '../../provider-process/provider-process-close'

/**
 * Windows accepts a voluntary stdin-end exit without reaping its process tree.
 * POSIX relays reap the tree of a worker they stop, but a worker that already
 * finished on its own must not have its detached background jobs
 * (screen/nohup/setsid) reaped when the relay is closed later (#82056).
 */
export function providerRelayProcessOptions(platform: NodeJS.Platform) {
  if (platform === 'win32') {
    return {
      policy: (supervised: boolean) => claudeChildClosePolicy(supervised, platform),
      acceptClose: claudeChildCloseProven
    }
  }
  return {
    policy: (supervised: boolean) => ({
      ...rootOnlyProviderClosePolicy(supervised),
      exitedRootIsClose: true
    }),
    acceptClose: claudeChildCloseProven
  }
}
