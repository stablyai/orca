import { useReducer, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  NO_REVIEW_SHEETS,
  reduceReviewSheets,
  reviewSheetIntents
} from '../diff-actions/mobile-diff-review-sheets'
import type { MobileDiffReviewQueueItem } from '../diff-state/mobile-diff-review-queue'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'
import { useMobileDiffReviewCommentActions } from './use-mobile-diff-review-comment-actions'
import { useMobileDiffReviewNoteDraft } from './use-mobile-diff-review-note-draft'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSelection: () => {}
}))
vi.mock('../../../drafts/durable-draft-fields', async () => {
  const react = await import('react')
  return { useDurableDraftField: () => react.useState('') }
})

const note = (id: string): DiffComment => ({
  id,
  worktreeId: 'w',
  filePath: 'a.ts',
  side: 'modified',
  lineNumber: 1,
  body: id,
  createdAt: 1
})

const ITEM: MobileDiffReviewQueueItem = {
  key: 'k',
  scope: 'unstaged',
  area: 'unstaged',
  filePath: 'a.ts',
  status: 'modified',
  title: 'a.ts',
  canStage: true,
  canUnstage: false,
  canDiscard: true,
  isGeneratedOrLockFile: false,
  diffIdentity: 'd',
  noteCount: 2,
  unsentNoteCount: 2,
  staleNoteCount: 0,
  isReviewed: false,
  changedSinceReview: false
}

let root: ReactTestRenderer | null = null
afterEach(() => act(() => root?.unmount()))

it.each(['saveComposer', 'deleteComment'] as const)(
  'closes its own note, not one opened while %s waits',
  async (action) => {
    const client = createFakeRpcClient()
    function useScreen() {
      const [screenState, setScreenState] = useState<ReviewScreenState>({
        kind: 'ready',
        status: { entries: [] },
        branchCompare: null,
        comments: [note('first'), note('second')],
        reviewState: { version: 1, files: {} }
      })
      const [{ requested: sheet }, dispatch] = useReducer(reduceReviewSheets, NO_REVIEW_SHEETS)
      const sheets = reviewSheetIntents(dispatch)
      const noteDraft = useMobileDiffReviewNoteDraft({ draftKey: 'd', openSheet: sheets.openSheet })
      const actions = useMobileDiffReviewCommentActions({
        client,
        connState: 'connected',
        worktreeId: 'w',
        screenState,
        currentItem: ITEM,
        readUnstagedDiffContentId: undefined,
        queue: [ITEM],
        filteredQueue: [ITEM],
        currentIndex: 0,
        sheet,
        composerBody: noteDraft.composerBody,
        setScreenState,
        selectIndex: () => {},
        navigationRef: { current: 0 },
        remoteViewed: () => null,
        noteDraft,
        setActionError: () => {},
        sheets
      })
      return { ...noteDraft, ...actions, sheet }
    }
    let screen!: ReturnType<typeof useScreen>
    function Screen() {
      screen = useScreen()
      return null
    }
    act(() => {
      root = create(<Screen />)
    })
    act(() => screen.openEditComposer(note('first')))
    act(() => screen.setComposerBody('first changed'))
    await act(async () => void screen[action]())
    act(() => screen.closeComposer())
    act(() => screen.openEditComposer(note('second')))
    act(() => screen.setComposerBody('second typed'))
    await act(async () =>
      client.requests[0].resolve({
        id: '1',
        ok: true,
        result: { worktree: {} },
        _meta: { runtimeId: 'r' }
      })
    )
    expect(screen.sheet).toMatchObject({
      kind: 'composer',
      composer: { comment: { id: 'second' } }
    })
    expect(screen.composerBody).toBe('second typed')
  }
)
