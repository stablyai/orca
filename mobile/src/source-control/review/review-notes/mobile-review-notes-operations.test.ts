import { expect, it } from 'vitest'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import { applyDiffCommentWrite } from '../../../../../src/shared/file-review/diff-comment-mutation'
import { WorktreeSet } from '../../../../../src/shared/rpc-contract/workspaces/worktree-params'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { persistDeliveredMobileReviewNotes } from './mobile-review-notes-operations'
import { createReviewNotesSync } from './mobile-review-notes-sync'

const note: DiffComment = {
  id: 'note',
  worktreeId: 'w',
  filePath: 'sample.ts',
  body: 'Review note',
  lineNumber: 1,
  createdAt: 1,
  side: 'modified',
  reviewedCommit: { commitOid: 'a'.repeat(40), parentOid: null }
}

it('retires only the revision that reached the agent through the conditional host command', async () => {
  const client = createFakeRpcClient()
  const old = { ...note, reviewedCommit: undefined }
  const sync = createReviewNotesSync()
  sync.host = [old]
  const cleanup = persistDeliveredMobileReviewNotes(client, 'w', sync, [old], () => {})
  await Promise.resolve()
  const request = client.requests[0]
  const params = WorktreeSet.parse(request.args[1])
  expect(params.diffComments).toBeUndefined()
  expect(params.diffCommentsBase).toBeUndefined()
  const retained = applyDiffCommentWrite([note], params)
  expect(retained).toEqual([note])
  request.resolve(rpcSuccess('r', { worktree: { worktreeId: 'w', diffComments: retained } }))
  await cleanup
  expect(sync.host).toEqual([note])

  const delivered = persistDeliveredMobileReviewNotes(client, 'w', sync, [note], () => {})
  await Promise.resolve()
  const nextRequest = client.requests[1]
  const cleared = applyDiffCommentWrite([note], WorktreeSet.parse(nextRequest.args[1]))
  expect(cleared).toEqual([])
  nextRequest.resolve(rpcSuccess('r2', { worktree: { worktreeId: 'w', diffComments: cleared } }))
  await delivered
  expect(sync.host).toEqual([])
})
