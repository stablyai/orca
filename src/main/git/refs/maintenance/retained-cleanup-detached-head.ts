import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'

export async function retainCleanupDetachedHead(
  head: string,
  options: GitExecOptions
): Promise<string> {
  if (!/^[0-9a-f]{40}$/.test(head)) {
    throw new Error('Could not retain an unverified detached cleanup commit.')
  }
  const ref = `refs/orca/cleanup/detached/${head}`
  const update = (oldHead: string) =>
    gitExecFileAsync(['update-ref', '--no-deref', ref, head, oldHead], options)
  try {
    await update('0'.repeat(40))
  } catch {
    options.signal?.throwIfAborted()
    await update(head)
  }
  return ref
}
