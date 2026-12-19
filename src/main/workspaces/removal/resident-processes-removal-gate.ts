import {
  assertNoWorktreeResidentProcesses,
  type WorkspaceProcessesPolicy
} from './worktree-resident-processes'

type RemovalGate = { finish: (removed: boolean) => Promise<void> }

/** A retry's removal gate that refuses over processes outside Orca in the folder it is about to delete,
 * including a folder already moved to trash (renaming keeps a process's cwd). The gate is taken first,
 * in the same tick as a resumed removal's startup fence, and released again on a refusal. */
export function refusingResidentProcesses<Gate extends RemovalGate>(
  acquire: (path: string) => Promise<Gate>,
  policy: WorkspaceProcessesPolicy,
  flow: 'local' | 'remote'
): (path: string) => Promise<Gate> {
  return async (path) => {
    const gate = await acquire(path)
    try {
      await assertNoWorktreeResidentProcesses(path, policy, flow)
    } catch (error) {
      await gate.finish(false)
      throw error
    }
    return gate
  }
}
