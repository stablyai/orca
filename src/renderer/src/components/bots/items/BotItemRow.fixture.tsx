import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { BotItemRow } from './BotItemRow'

const now = Date.now()
const min = 60_000

function inProgress(number: number, title: string, live: boolean, age: number): BotItem {
  return makeTestBotItem(number, {
    title,
    lastActivityAt: now - age * min,
    links: [
      {
        kind: 'dispatch',
        ref: `ctx_${number}`,
        latest: null,
        title: 'Worker',
        state: live ? 'working' : 'completed',
        host: null,
        startedAt: now - age * min,
        settledAt: live ? null : now - min,
        report: null,
        pr: null
      }
    ]
  })
}

function Row({
  item,
  at = now,
  canDelete = false
}: {
  item: BotItem
  at?: number
  canDelete?: boolean
}): React.JSX.Element {
  return (
    <BotItemRow
      item={item}
      stale={false}
      snoozing={{ snooze: () => {}, pick: () => {}, dialog: null }}
      unseen={false}
      selected={false}
      selecting={false}
      now={at}
      onSelect={() => {}}
      onAction={() => {}}
      canDelete={canDelete}
    />
  )
}

// Status glyphs at one weight: In progress with a running and a finished worker (both still), then the
// other statuses.
export const statusGlyphs = defineFixture({
  width: 340,
  render: () => (
    <div role="list" className="@container bg-sidebar p-1">
      <Row item={inProgress(3, 'Fix flaky relay reconnect test', true, 16)} />
      <Row item={inProgress(4, 'Draft release notes for 1.4.240', false, 29)} />
      <Row
        item={makeTestBotItem(5, {
          title: 'Pick a name for the Items tab',
          status: 'needs_you',
          question: { eventId: 'e2', text: 'Items or Tasks? Items matches the CLI.' },
          lastActivityAt: now - 12 * min
        })}
      />
      <Row
        item={makeTestBotItem(6, {
          title: 'Audit stale worktrees',
          status: 'planned',
          lastActivityAt: now - 90 * min
        })}
      />
      <Row
        item={makeTestBotItem(7, {
          title: 'Hold mail while paused',
          status: 'done',
          lastActivityAt: now - 300 * min
        })}
      />
      <Row
        item={makeTestBotItem(8, {
          title: 'Old idea',
          status: 'canceled',
          lastActivityAt: now - 600 * min
        })}
      />
    </div>
  )
})

// A long title with its row focused: the actions fade over the title's end.
export const actionsOverLongTitle = defineFixture({
  width: 420,
  render: () => (
    <div role="list" className="@container bg-sidebar p-1">
      <Row
        item={makeTestBotItem(9, {
          title: 'Why worker-start --worktree current put a worker under Capstone Home',
          status: 'needs_you',
          question: { eventId: 'e3', text: 'Findings, all read-only (full report in the worker).' },
          lastActivityAt: now - 4 * min
        })}
      />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLElement>('[data-bot-item-open]')?.focus({ focusVisible: false })
  }
})

// A narrow sidebar: Done, Snooze, and Cancel still fit over the title's end.
export const actionsNarrow = defineFixture({
  width: 240,
  render: () => (
    <div role="list" className="@container bg-sidebar p-1">
      <Row
        item={makeTestBotItem(10, {
          title: 'Pick a name for the Items tab',
          status: 'needs_you',
          question: { eventId: 'e4', text: 'Items or Tasks? Items matches the CLI.' },
          lastActivityAt: now - 12 * min
        })}
      />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLElement>('[data-bot-item-open]')?.focus({ focusVisible: true })
  }
})

export const waitingHoverCard = defineFixture({
  width: 640,
  render: () => {
    const at = new Date(2026, 11, 8, 4).getTime()
    const wakeAt = at + 24 * min
    return (
      <div className="flex justify-end bg-background p-4">
        <div
          role="list"
          data-right-sidebar-panel=""
          className="@container w-[340px] rounded-md border bg-sidebar p-1"
        >
          <Row
            at={at}
            item={makeTestBotItem(748, {
              title: 'Fix flaky checkout test',
              status: 'waiting',
              lastActivityAt: at - 15 * min,
              wait: { text: 'Checks rerunning on PR #48061.', at: at - 15 * min },
              links: [
                {
                  kind: 'automation',
                  ref: 'wait-ci',
                  name: 'PR acme/app#48061',
                  active: true,
                  on: [{ source: 'github', event: 'ci_finished', subject: 'acme/app#48061' }],
                  wakesAt: wakeAt
                }
              ]
            })}
          />
          <Row
            at={at}
            item={makeTestBotItem(736, {
              title: 'Re-check usage limit',
              status: 'waiting',
              lastActivityAt: at - 22 * min,
              wait: { text: 'Usage resets at 4:20 AM.', at: at - 22 * min },
              links: [
                {
                  kind: 'automation',
                  ref: 'wait-rem',
                  name: 'Usage check',
                  active: true,
                  wakesAt: wakeAt
                }
              ]
            })}
          />
          <Row
            at={at}
            item={makeTestBotItem(733, {
              title: 'Get final icon set',
              status: 'waiting',
              lastActivityAt: at - 60 * min,
              wait: { text: 'Asked Priya by email.', at: at - 60 * min },
              links: []
            })}
          />
        </div>
      </div>
    )
  },
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLElement>('[data-bot-item="748"] [data-bot-item-open]')
    if (trigger) {
      trigger.dispatchEvent(
        new PointerEvent('pointerover', { pointerType: 'mouse', bubbles: true })
      )
      trigger.dispatchEvent(
        new PointerEvent('pointerenter', { pointerType: 'mouse', bubbles: false })
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 550))
  }
})

// Right-clicking a closed item opens its destructive permanent-delete context menu.
export const closedContextMenu = defineFixture({
  width: 340,
  render: () => (
    <div role="list" className="@container bg-sidebar p-1 pb-16">
      <Row
        canDelete
        item={makeTestBotItem(7, {
          title: 'Hold mail while paused',
          status: 'done',
          lastActivityAt: now - 300 * min
        })}
      />
      <Row
        canDelete
        item={makeTestBotItem(8, {
          title: 'Old idea',
          status: 'canceled',
          lastActivityAt: now - 600 * min
        })}
      />
    </div>
  ),
  interact: async (frame) => {
    const row = frame.querySelector<HTMLElement>('[data-bot-item="7"]')
    if (row) {
      const rect = row.getBoundingClientRect()
      row.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + 120,
          clientY: rect.top + rect.height / 2
        })
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
})
