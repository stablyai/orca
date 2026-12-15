import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { groupBotItems } from '../../../../../shared/bots/bot-item-groups'
import { BotItemsList } from './BotItemsList'

const now = Date.now()
const min = 60_000

const bot: Bot = {
  id: 'fixture-bot',
  name: 'Bot builder',
  hostId: 'local',
  folder: 'bot-builder',
  folderWorkspaceId: 'w1',
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

const closedTitles = [
  'Ship the relay reconnect fix',
  'Rename the Items tab',
  'Draft release notes for 1.4.240',
  'Answer the Slack thread about pricing',
  'Bump the Electron version',
  'Clean up stale worktrees',
  'Triage Linear inbox',
  'Fix the sidebar search overlap'
]

const items = [
  makeTestBotItem(40, { title: 'Fix flaky relay reconnect test', lastActivityAt: now - 3 * min }),
  makeTestBotItem(41, {
    title: 'Pick a name for the export menu',
    status: 'planned',
    lastActivityAt: now - 20 * min
  }),
  ...closedTitles.map((title, index) =>
    makeTestBotItem(30 - index, {
      title,
      status: index % 3 === 2 ? 'canceled' : 'done',
      lastActivityAt: now - (index + 1) * 45 * min
    })
  )
]

// Closed and Planned start folded, each with its quiet count; In progress is open and counts nothing.
export const closedFolded = defineFixture({
  width: 340,
  render: () => (
    <div className="@container bg-sidebar p-1">
      <BotItemsList
        bot={bot}
        groups={groupBotItems(items, null, now, 'e10')}
        seenEventId="e10"
        closedTotal={12}
        onMoreClosed={null}
        staleDays={null}
        now={now}
        onOpen={() => {}}
      />
    </div>
  )
})

const hour = 60 * min
const snoozeItems = [
  makeTestBotItem(41, {
    title: 'Pick the release headline',
    status: 'needs_you',
    question: { eventId: 'e41', text: 'A or B for the Nov 20 note? Drafts linked.' },
    lastActivityAt: now - 2 * hour
  }),
  makeTestBotItem(38, {
    title: 'Approve staging cutover window',
    status: 'needs_you',
    question: { eventId: 'e38', text: 'OK to cut over Saturday 6 AM ET?' },
    lastActivityAt: now - 26 * hour
  }),
  makeTestBotItem(36, {
    title: 'Rename Look around in settings copy',
    status: 'needs_you',
    question: { eventId: 'e36', text: 'Explore or Look for work?' },
    lastActivityAt: now - 3 * 24 * hour,
    snoozedUntil: now + 40 * hour
  }),
  makeTestBotItem(33, { title: 'Upgrade the relay base image', lastActivityAt: now - 14 * min }),
  makeTestBotItem(29, {
    title: 'Audit unused connector scopes',
    status: 'planned',
    lastActivityAt: now - 4 * 24 * hour,
    snoozedUntil: now + 5 * 24 * hour
  })
]

// Snoozed after Planned, unfolded: soonest back first, each with its wake time; Needs you counts 2.
export const snoozed = defineFixture({
  width: 340,
  render: () => (
    <div className="@container bg-sidebar p-1">
      <BotItemsList
        bot={bot}
        groups={groupBotItems(snoozeItems, 5, now, 'e10')}
        seenEventId="e10"
        closedTotal={0}
        onMoreClosed={null}
        staleDays={5}
        now={now}
        onOpen={() => {}}
      />
    </div>
  ),
  interact: async (frame) => {
    const header = [...frame.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
      (button) => button.getAttribute('aria-label') === 'Snoozed'
    )
    if (header?.getAttribute('aria-expanded') === 'false') {
      header.click()
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})

const waitItems = [
  makeTestBotItem(52, {
    title: 'Pick the last line of the onboarding card',
    status: 'needs_you',
    question: { eventId: 'e52', text: 'Which line should close the card?' },
    lastActivityAt: now - 2 * hour
  }),
  makeTestBotItem(56, { title: 'Fix the right panel scroll e2e', lastActivityAt: now - 3 * hour }),
  makeTestBotItem(49, {
    title: 'Check the relay fix on staging',
    status: 'waiting',
    wait: { text: 'Staging deploy of the relay fix', at: now - 7 * hour },
    lastActivityAt: now - 7 * hour
  }),
  makeTestBotItem(44, {
    title: 'Polish the Items empty state',
    status: 'waiting',
    wait: { text: 'Claude usage resets Nov 26, 9:00 AM', at: now - 26 * hour },
    lastActivityAt: now - 26 * hour
  }),
  makeTestBotItem(40, { title: 'Write the release note', status: 'planned', lastActivityAt: now })
]

// Waiting between In progress and Planned, open, one line per row with its age.
export const waiting = defineFixture({
  width: 340,
  render: () => (
    <div className="@container bg-sidebar p-1">
      <BotItemsList
        bot={bot}
        groups={groupBotItems(waitItems, 5, now, 'e10')}
        seenEventId="e10"
        closedTotal={0}
        onMoreClosed={null}
        staleDays={5}
        now={now}
        onOpen={() => {}}
      />
    </div>
  )
})

const alice = { accountId: 'a', name: 'Alice Park' }
const bo = { accountId: 'b', name: 'Bo Chen' }
const everyoneItems = [
  makeTestBotItem(62, {
    title: 'Check the crash reports for 1.4.231',
    status: 'needs_you',
    question: { eventId: 'e62', text: 'File it upstream?' },
    people: [alice],
    lastActivityAt: now - 40 * min
  }),
  makeTestBotItem(61, {
    title: 'Approve the 1.4.232 release notes',
    status: 'needs_you',
    question: { eventId: 'e61', text: 'Ship these notes?' },
    lastActivityAt: now - hour
  }),
  makeTestBotItem(63, {
    title: 'Fix the updater crash on Windows 10',
    lastActivityAt: now - 12 * min
  }),
  makeTestBotItem(57, {
    title: 'Draft the Windows installer FAQ',
    people: [alice],
    lastActivityAt: now - hour
  }),
  makeTestBotItem(59, {
    title: 'Draft the onboarding checklist',
    people: [bo],
    lastActivityAt: now - 4 * hour
  })
]

// Everyone's items on a shared agent: a teammate's row names them before its age; the owner's are unmarked.
export const everyone = defineFixture({
  width: 340,
  render: () => (
    <div className="@container bg-sidebar p-1">
      <BotItemsList
        bot={bot}
        groups={groupBotItems(everyoneItems, 5, now, 'e100')}
        seenEventId="e100"
        closedTotal={0}
        onMoreClosed={null}
        staleDays={5}
        now={now}
        onOpen={() => {}}
        personMark={(item) => item.people?.map((person) => person.name).join(', ') ?? null}
      />
    </div>
  )
})

// Closed section unfolded, right-clicking a closed item and picking Delete permanently opens the confirm dialog.
export const closedDeleteConfirm = defineFixture({
  width: 480,
  render: () => (
    <div className="@container min-h-[320px] bg-sidebar p-2">
      <BotItemsList
        bot={bot}
        groups={groupBotItems(items, null, now, 'e10')}
        seenEventId="e10"
        closedTotal={12}
        onMoreClosed={null}
        staleDays={null}
        now={now}
        onOpen={() => {}}
      />
    </div>
  ),
  interact: async (frame) => {
    const closedHeader = [
      ...frame.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')
    ].find((button) => button.parentElement?.querySelector('h3')?.textContent?.trim() === 'Closed')
    if (closedHeader?.getAttribute('aria-expanded') === 'false') {
      closedHeader.click()
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
    const row = frame.querySelector<HTMLElement>('[data-bot-item="30"]')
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
    const menuItem = document.querySelector<HTMLElement>('[role="menuitem"]')
    menuItem?.click()
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})
