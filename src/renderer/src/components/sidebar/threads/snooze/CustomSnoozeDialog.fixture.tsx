import { defineFixture } from '../../../../component-fixtures/component-fixture'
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
  document.querySelector<HTMLElement>('[data-day][aria-current="date"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 300))
})
