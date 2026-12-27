import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ChecksPanelReviewHeader } from './review-header'

export const moreActions = defineFixture({
  width: 305,
  render: () => (
    <div className="h-36 bg-background px-3 py-3 text-foreground">
      <ChecksPanelReviewHeader
        review={{
          provider: 'github',
          number: 747,
          title: 'Add retry to the upload queue',
          state: 'open',
          url: 'https://github.com/example/app/pull/747',
          status: 'success',
          updatedAt: '2026-01-05T10:00:00Z',
          mergeable: 'MERGEABLE'
        }}
        isRefreshing={false}
        canUnlinkReview
        canLinkAnotherReview
        modifierHintDestination={null}
        onRefresh={() => {}}
        onOpenReview={() => {}}
        onOpenInOrca={() => {}}
        onUnlinkReview={() => {}}
        onLinkAnotherReview={() => {}}
      />
    </div>
  ),
  interact: (frame) => {
    frame
      .querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
  }
})
