// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { buildMobileDiffReviewQueue, filterMobileDiffReviewQueue } from './mobile-diff-review-queue'
import { useMobileDiffReviewSelection } from './use-mobile-diff-review-selection'

it('opens no file when the tapped file left the queue', () => {
  const queue = filterMobileDiffReviewQueue(
    buildMobileDiffReviewQueue({
      worktreeId: 'w',
      statusEntries: ['a.ts', 'b.ts', 'c.ts'].map((path) => ({
        path,
        status: 'modified' as const,
        area: 'unstaged' as const
      })),
      branchEntries: [],
      comments: [],
      reviewState: { version: 1, files: {} }
    }),
    'unstaged'
  )
  const shown: (string | null)[] = []
  function Probe() {
    const selection = useMobileDiffReviewSelection(
      queue,
      { filePath: 'gone.ts', area: 'unstaged' },
      () => {}
    )
    shown.push(selection.currentItem?.filePath ?? null)
    return null
  }
  const root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Probe)))

  expect(shown).not.toContain('a.ts')
  expect(shown.at(-1)).toBeNull()

  act(() => root.unmount())
})
