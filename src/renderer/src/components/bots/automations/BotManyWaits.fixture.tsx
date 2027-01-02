// A bot with hundreds of one-time waits: five show in place, the rest behind "Show N more".
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  botPanelPage,
  fixtureAutomation as automation,
  stubBotPanel
} from '../../../component-fixtures/fixture-bot-panel'
import type { BotActivity } from '#shared/bots/work/bot-activity-model'
import BotActivityPanel from '../panel/BotActivityPanel'

const HOUR = 3_600_000
const now = Date.now()

function activity(waits: number, firstDue = 2 * HOUR): BotActivity {
  return {
    workers: [],
    inProgress: [],
    completed: [],
    automations: [
      {
        ...automation('a-failed', 'Label new bugs', 'FREQ=DAILY', { nextRunAt: now + 20 * HOUR }),
        failing: true
      },
      ...[1, 2, 3, 4, 5].map((n) =>
        automation(`a-${n}`, `Daily report ${n}`, 'FREQ=DAILY', { nextRunAt: now + n * 5 * HOUR })
      ),
      automation('a-paused', 'Monthly report', 'FREQ=MONTHLY', { enabled: false })
    ],
    // The host sends them soonest first.
    waits: Array.from({ length: waits }, (_, index) =>
      automation(`w-${index}`, `Check build ${index + 1}`, '', {
        once: { by: now + firstDue + index * 2 * HOUR }
      })
    )
  }
}

async function showMore(frame: HTMLElement): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const more = [...frame.querySelectorAll('button')].find((each) =>
      each.textContent?.includes('915')
    )
    if (more) {
      more.click()
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  throw new Error('fixture: Show 915 more never appeared')
}

const Panel = (): React.JSX.Element => (
  <div className="flex h-[720px] flex-col bg-sidebar">
    <BotActivityPanel />
  </div>
)

const panel = (
  waits: number,
  width: number,
  interact?: (frame: HTMLElement) => Promise<void>,
  firstDue?: number
) =>
  defineFixture({
    width,
    store: botPanelPage(true, null),
    setup: stubBotPanel(activity(waits, firstDue)),
    render: () => <Panel />,
    interact
  })

export const collapsed = panel(920, 340)
export const expanded = panel(920, 340, showMore)
export const narrow = panel(920, 220)
export const sixShowAll = panel(6, 340)
export const seven = panel(7, 340)
// Past its deadline but not started yet: still the soonest, never behind the button.
export const overdueFirst = panel(920, 340, undefined, -HOUR / 2)
