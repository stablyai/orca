import {
  claudeChildClosePolicy,
  claudeChildCloseProven
} from '../../claude/child-process/claude-child-exit-proof-ladder'

/** Windows accepts a voluntary stdin-end exit without reaping its process tree. */
export function providerRelayProcessOptions(platform: NodeJS.Platform, requireTreeProof = false) {
  if (platform === 'win32' && !requireTreeProof) {
    return {
      policy: (supervised: boolean) => claudeChildClosePolicy(supervised, platform),
      acceptClose: claudeChildCloseProven
    }
  }
  return {
    acceptClose: (result: { root: string; tree: string | null }) =>
      result.root === 'exited' && result.tree === 'exited'
  }
}
