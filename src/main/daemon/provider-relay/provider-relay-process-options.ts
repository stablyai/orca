import {
  claudeChildClosePolicy,
  claudeChildCloseProven
} from '../../claude/child-process/claude-child-exit-proof-ladder'

/** Windows accepts a voluntary stdin-end exit without reaping its process tree. */
export function providerRelayProcessOptions(platform: NodeJS.Platform, agent?: unknown) {
  const claudeRefresh = agent === 'claude-code' ? { waitForClaudeRefresh: true } : {}
  if (platform === 'win32') {
    return {
      policy: (supervised: boolean) => claudeChildClosePolicy(supervised, platform),
      acceptClose: claudeChildCloseProven,
      ...claudeRefresh
    }
  }
  return {
    acceptClose: (result: { root: string; tree: string | null }) =>
      result.root === 'exited' && result.tree === 'exited',
    ...claudeRefresh
  }
}
