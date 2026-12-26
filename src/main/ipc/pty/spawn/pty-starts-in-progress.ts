import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'

type PtyStart = { workspaceId: string; ended: Promise<void> }

// No running-terminal list shows a start until its shell runs, which can take seconds.
const startsInProgress = new Set<PtyStart>()

export function trackPtyStart(args: {
  worktreeId?: string
  connectionId?: string | null
}): () => void {
  if (!args.worktreeId || args.connectionId) {
    return () => {}
  }
  let end!: () => void
  const ended = new Promise<void>((resolve) => (end = resolve))
  const start = { workspaceId: physicalWorkspaceOf(args.worktreeId), ended }
  startsInProgress.add(start)
  return () => {
    startsInProgress.delete(start)
    end()
  }
}

/** Waits for terminals starting in these workspaces; returns the workspaces still starting one at the limit. */
export async function settlePtyStarts(
  workspaceIds: readonly string[],
  timeoutMs: number
): Promise<string[]> {
  const ids = new Set(workspaceIds)
  const starting = (): PtyStart[] =>
    [...startsInProgress].filter((start) => ids.has(start.workspaceId))
  if (starting().length === 0) {
    return []
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let expired = false
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      expired = true
      resolve()
    }, timeoutMs)
  })
  try {
    for (let left = starting(); left.length > 0 && !expired; left = starting()) {
      await Promise.race([Promise.all(left.map(({ ended }) => ended)), limit])
    }
  } finally {
    clearTimeout(timer)
  }
  return [...new Set(starting().map(({ workspaceId }) => workspaceId))]
}
