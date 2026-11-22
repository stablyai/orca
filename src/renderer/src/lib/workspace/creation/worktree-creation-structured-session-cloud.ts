// Orca Cloud: while a create opens its chat, the workspace's first surface is claimed for it, so no
// seeded shell shows in front of the chat. Released however the launch ends.
import { claimFirstSurfaceForStructuredCreate } from './structured-create-first-surface-claim'

export function claimingFirstSurface<A extends { worktreeId: string }, R>(
  launch: (args: A) => Promise<R>
): (args: A) => Promise<R> {
  return async (args) => {
    const release = claimFirstSurfaceForStructuredCreate(args.worktreeId)
    try {
      return await launch(args)
    } finally {
      release()
    }
  }
}
