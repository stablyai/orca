import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { expectElementWraps } from '@/component-fixtures/expect-element-wraps'
import { PullRequestActivitySection } from './pull-request-activity-section'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'

// Synthetic data only: invented author, title and URLs; an inline avatar keeps the fixture offline.
const noAvatar =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Ccircle cx='10' cy='10' r='10' fill='%23888'/%3E%3C/svg%3E"
const review: HostedReviewInfo = {
  provider: 'github',
  number: 1,
  title: 'Sample change',
  state: 'open',
  url: 'https://example.com/pr/1',
  status: 'success',
  updatedAt: '2026-01-05T12:00:00Z',
  mergeable: 'MERGEABLE'
}

// The right sidebar's 220px minimum plus the frame's 16px padding on each side: the filter must wrap, not scroll sideways.
const narrowSidebar = (language?: 'es') =>
  defineFixture({
    width: 252,
    render: () => (
      <PullRequestActivitySection
        review={review}
        pr={null}
        details={null}
        checks={[]}
        gitLabPipelineCheck={null}
        loadingSkeleton={false}
        commentsLoading={false}
        comments={[
          {
            id: 1,
            author: 'sample-reviewer',
            authorAvatarUrl: noAvatar,
            body: 'Could this read the cached value first?',
            createdAt: '2026-01-05T10:00:00Z',
            url: 'https://example.com/c1',
            path: 'src/panel/list.tsx',
            line: 42,
            threadId: 't1',
            isResolved: false
          }
        ]}
      />
    ),
    interact: async (frame) => {
      if (language) {
        await i18n.changeLanguage(await loadRendererUiLanguage(language))
      }
      await expectElementWraps(
        () => frame.querySelector('[role="group"]')?.parentElement,
        'Activity header row'
      )
    }
  })

export const narrow = narrowSidebar()
// Longer tab labels must wrap within the filter too.
export const narrowSpanish = narrowSidebar('es')
