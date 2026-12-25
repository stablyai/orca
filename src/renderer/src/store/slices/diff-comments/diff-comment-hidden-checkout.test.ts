import { beforeEach, expect, it, vi } from 'vitest'
import type { DetectedWorktree } from '../../../../../shared/worktree/types'
import { createStore, host, note, OWNER, updateMeta, WT } from './diff-comment-host.test-fixture'
import { selectDiffCommentView } from './diff-comment-owner'

const REPO = 'repo-1'
const DRAFT = {
  worktreeId: WT,
  filePath: 'sample.ts',
  lineNumber: 2,
  body: 'Hidden checkout note',
  side: 'modified'
} as const

/** A checkout whose repo hides external worktrees is only a detected row; SSH holds its same-id twin. */
function createHiddenCheckoutStore() {
  const store = createStore([])
  const [row] = store.getState().worktreesByRepo[REPO]
  const detected: DetectedWorktree = {
    ...row,
    ownership: 'external',
    selectedCheckout: false,
    visible: false
  }
  const twin: DetectedWorktree = { ...detected, hostId: 'ssh:remote', diffComments: [note('twin')] }
  store.setState({
    repos: [
      ...store.getState().repos,
      { ...store.getState().repos[0], executionHostId: undefined, connectionId: 'remote' }
    ],
    worktreesByRepo: { [REPO]: [] },
    detectedWorktreesByRepo: {
      [REPO]: { repoId: REPO, authoritative: true, source: 'git', worktrees: [detected, twin] }
    }
  })
  const rows = () => store.getState().detectedWorktreesByRepo[REPO].worktrees
  return { store, row, twin, rows }
}

beforeEach(() => {
  updateMeta.mockClear()
  host.gate = null
})

it('saves a note on a hidden checkout and leaves its same-id twin alone', async () => {
  const { store, row, twin, rows } = createHiddenCheckoutStore()

  const saved = await store.getState().addDiffComment(OWNER, DRAFT)

  expect(saved?.body).toBe(DRAFT.body)
  expect(host.notes).toEqual([saved])
  expect(rows()[0].diffComments).toEqual([saved])
  expect(rows()[1]).toBe(twin)

  // Shown later: both rows of the copy keep one list.
  store.setState({ worktreesByRepo: { [REPO]: [{ ...row, diffComments: host.notes }] } })
  await store.getState().deleteDiffComment(OWNER, saved!.id)
  expect(store.getState().worktreesByRepo[REPO][0].diffComments).toEqual([])
  expect(rows()[0].diffComments).toEqual([])
  expect(rows()[1]).toBe(twin)
})

it('takes a refused note back off a hidden checkout', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { store, rows } = createHiddenCheckoutStore()
  host.gate = async () => {
    throw new Error('refused')
  }

  const adding = store.getState().addDiffComment(OWNER, DRAFT)
  expect(rows()[0].diffComments).toHaveLength(1)

  expect(await adding).toBeNull()
  expect(rows()[0].diffComments).toEqual([])
})

it('shows a sole hidden checkout to a tab that names no host', () => {
  const { store } = createHiddenCheckoutStore()
  const listing = store.getState().detectedWorktreesByRepo[REPO]
  const notes = [note('a')]
  store.setState({
    detectedWorktreesByRepo: {
      [REPO]: { ...listing, worktrees: [{ ...listing.worktrees[0], diffComments: notes }] }
    }
  })
  expect(selectDiffCommentView(store.getState(), WT, {})).toEqual({ owner: OWNER, comments: notes })
})
