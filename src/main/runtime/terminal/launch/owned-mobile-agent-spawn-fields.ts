import type { OwnedMobileTerminalCreateOptions } from './mobile-terminal-create-options'

export function ownedMobileAgentSpawnFields(
  opts: Pick<
    OwnedMobileTerminalCreateOptions,
    'launchAgent' | 'claudeAccountId' | 'trustWorktreeId' | 'launchRuntime'
  >
) {
  return {
    ...(opts.launchAgent ? { launchAgent: opts.launchAgent } : {}),
    ...(opts.claudeAccountId ? { claudeAccountId: opts.claudeAccountId } : {}),
    ...(opts.trustWorktreeId ? { trustWorktreeId: opts.trustWorktreeId } : {}),
    ...(opts.launchRuntime ? { launchRuntime: opts.launchRuntime } : {})
  }
}
