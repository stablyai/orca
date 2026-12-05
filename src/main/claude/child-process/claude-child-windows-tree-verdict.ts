import type { ProviderChild } from '../../provider-process/provider-child'
import type { DescendantTreeVerdict } from '../../pty/process-retirement/pty-descendant-exit-verification'
import { terminateWindowsProcessTree } from '../../pty/process-retirement/windows-process-tree-kill'
import { terminateClaudeRoot } from './claude-child-root-termination'

export type ClaudeWindowsTreeVerdictInput = {
  child: Pick<ProviderChild, 'kill'>
  rootPid: number
  site: string
  exited: () => boolean
  terminateWindowsTree?: (rootPid: number) => Promise<boolean>
  terminateOwnedWindowsTree?: () => boolean | Promise<boolean>
}

export async function judgeClaudeWindowsTree(
  input: ClaudeWindowsTreeVerdictInput
): Promise<{ verdict: DescendantTreeVerdict; killDelivered: boolean }> {
  const tryOwnedTree = async (): Promise<boolean> =>
    (await Promise.resolve(input.terminateOwnedWindowsTree?.()).catch(() => false)) === true

  if (input.exited()) {
    const terminated = await tryOwnedTree()
    // Without an owned job, an exited root's pid can no longer address its tree.
    return { verdict: terminated ? 'exited' : 'unverifiable', killDelivered: terminated }
  }
  const terminateTree =
    input.terminateWindowsTree ??
    ((pid: number) => terminateWindowsProcessTree(pid, { site: input.site }))
  let terminated = await terminateTree(input.rootPid).catch(() => false)
  try {
    terminateClaudeRoot({ child: input.child, exited: input.exited })
  } catch {
    // Exact-root cleanup cannot retract successful tree termination.
  }
  if (!terminated) {
    terminated = await tryOwnedTree()
  }
  return { verdict: terminated ? 'exited' : 'unverifiable', killDelivered: terminated }
}
