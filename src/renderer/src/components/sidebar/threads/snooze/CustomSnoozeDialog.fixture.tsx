import { defineFixture } from '@/component-fixtures/component-fixture'
import { CustomSnoozeDialogHost } from './CustomSnoozeDialog'
import { requestCustomSnooze } from './custom-snooze-request'

const dialog = (interact?: () => Promise<void>) =>
  defineFixture({
    width: 400,
    setup: () => void requestCustomSnooze('Fix the failing totals in the checkout summary'),
    render: () => (
      <div className="h-120">
        <CustomSnoozeDialogHost />
      </div>
    ),
    interact
  })

export const tomorrow = dialog()
/** Moves on from 9:00 AM once that has passed. */
export const today = dialog(async () => {
  // The selection starts on tomorrow, which can be in the next month.
  const selected = document.querySelector<HTMLButtonElement>('[aria-selected="true"] [data-day]')
  selected?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  await new Promise(requestAnimationFrame)
  const current = document.querySelector<HTMLButtonElement>('[data-day][aria-current="date"]')
  if (!current) {
    throw new Error('Today is missing from the snooze calendar')
  }
  current.click()
})
