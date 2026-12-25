// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { BotItemLoading } from './BotItemLoading'
import { BotItemBody } from './BotItemView'
import type { BotItemViewRead } from './use-bot-item-view'

afterEach(cleanup)

const item = makeTestBotItem(6, { title: 'Ship the share dialog' })
const unread: BotItemViewRead = {
  item,
  events: [],
  eventsRead: false,
  refreshed: false,
  hasEarlier: false,
  failed: false,
  deleted: false,
  loadEarlier: () => {},
  retry: () => {}
}

function page(view: Partial<BotItemViewRead> = {}): React.JSX.Element {
  return (
    <TooltipProvider>
      <BotItemBody
        bot={fixtureCos}
        item={item}
        view={{ ...unread, ...view }}
        deleted={view.deleted}
      />
    </TooltipProvider>
  )
}

const skeleton = (): Element | null => document.querySelector('[data-bot-item-activity-skeleton]')

it('holds a skeleton in Activity until the read lands, then never both', async () => {
  const { rerender } = render(page())
  expect(skeleton()?.closest('[role="status"]')?.textContent).toBe('Loading item…')
  expect(screen.queryByText('No comments yet.')).toBeNull()
  await act(async () => rerender(page({ eventsRead: true, refreshed: true })))
  expect(await screen.findByText('No comments yet.')).toBeTruthy()
  expect(skeleton()).toBeNull()
  expect(screen.queryByText('Loading item…')).toBeNull()
})

it.each([{ failed: true }, { deleted: true }])(
  'shows no skeleton for an unread Activity that is %o',
  async (state) => {
    await act(async () => void render(page(state)))
    expect(screen.getByText('Activity')).toBeTruthy()
    expect(skeleton()).toBeNull()
  }
)

it('draws the same Activity on the page opened from a link, silent beside its pane announcer', () => {
  render(<BotItemLoading />)
  expect(skeleton()).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
})
