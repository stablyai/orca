import { expect, it } from 'vitest'
import type { StructuredSessionSnapshotApplyOptions } from './snapshot-apply'
import { createPendingWorkerChatPlacements } from './pending-worker-chat-placements'

const WORKTREE = 'repo::/worktree'

function workerNotice(sessionId: string) {
  return {
    worktreeId: WORKTREE,
    sessionId,
    placement: { creator: { sessionId: 'coordinator' }, siblings: [] }
  }
}

/** One snapshot apply: records the notices it is offered and accepts the `published` chats. */
function applyPublishing(published: string[], offered: string[][]) {
  return (options: StructuredSessionSnapshotApplyOptions): void => {
    offered.push([...(options.workerChatPlacements?.keys() ?? [])])
    for (const sessionId of published) {
      options.onAcceptedAgentSession?.(WORKTREE, sessionId)
    }
  }
}

it('a census places the worker chats it brings in and keeps notices for chats published after it', () => {
  const placements = createPendingWorkerChatPlacements()
  placements.hold(workerNotice('in-census'))
  placements.hold(workerNotice('after-census'))
  const offered: string[][] = []

  placements.applyCensus({}, applyPublishing(['in-census'], offered))
  placements.applyUpdate({}, applyPublishing(['after-census'], offered))
  placements.applyUpdate({}, applyPublishing([], offered))

  expect(offered).toEqual([['in-census', 'after-census'], ['after-census'], []])
})
