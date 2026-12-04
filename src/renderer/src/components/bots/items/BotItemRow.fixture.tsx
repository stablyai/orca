import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import { formatGroupItemSubtitle } from '../../../../../shared/bots/bot-group-item-subtitle'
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

function Row({ item }: { item: BotItem }): React.JSX.Element {
  return (
    <BotItemRow
      item={item}
      stale={false}
      snoozing={{ snooze: () => {}, pick: () => {}, dialog: null }}
      unseen={false}
      selected={false}
      selecting={false}
      now={now}
      onSelect={() => {}}
      onAction={() => {}}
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

function fixtureBot(id: string, name: string): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `w-${id}`,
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
}

const groupBots = {
  frontend: fixtureBot('frontend-dev', 'frontend-dev'),
  backend: fixtureBot('backend-dev', 'backend-dev'),
  reviewer: fixtureBot('frontend-reviewer', 'frontend-reviewer'),
  lead: fixtureBot('lead', 'lead')
}

const groupSubtitleLabels = {
  homeChat: 'Home Chat',
  chatFallback: 'Chat',
  fromSender: (sender: string) => `from ${sender}`
}

export const groupOwnerClarity = defineFixture({
  width: 360,
  render: () => {
    const rows: readonly { item: BotItem; face: Bot; outsideGroup: boolean }[] = [
      {
        item: makeTestBotItem(68, {
          title: 'Fix PR #68 sidebar layout',
          owner: { botId: 'frontend-dev', name: 'frontend-dev' },
          chat: { kind: 'chat', id: 'c1', title: 'lead: Fix PR #68 sidebar layout' },
          lastActivityAt: now - 5 * min
        }),
        face: groupBots.frontend,
        outsideGroup: true
      },
      {
        item: makeTestBotItem(69, {
          title: 'Fix relay reconnect backoff',
          owner: { botId: 'backend-dev', name: 'backend-dev' },
          chat: { kind: 'home', id: 'c2', title: null },
          lastActivityAt: now - 14 * min
        }),
        face: groupBots.backend,
        outsideGroup: true
      },
      {
        item: makeTestBotItem(70, {
          title: 'Verify muted unread contrast',
          owner: { botId: 'frontend-reviewer', name: 'frontend-reviewer' },
          chat: { kind: 'chat', id: 'c3', title: 'lead: Wave 2 UI audit' },
          lastActivityAt: now - 25 * min
        }),
        face: groupBots.reviewer,
        outsideGroup: true
      },
      {
        item: makeTestBotItem(71, {
          title: 'Coordinate release checklist',
          owner: { botId: 'lead', name: 'lead' },
          chat: { kind: 'chat', id: 'group-room', title: 'Release crew' },
          lastActivityAt: now - 40 * min
        }),
        face: groupBots.lead,
        outsideGroup: false
      }
    ]
    return (
      <div role="list" className="@container bg-sidebar p-1">
        {rows.map(({ item, face, outsideGroup }) => {
          const subtitle = formatGroupItemSubtitle({
            ownerName: face.name,
            itemTitle: item.title,
            chat: item.chat,
            outsideGroup,
            labels: groupSubtitleLabels
          })
          return (
            <BotItemRow
              key={item.uid}
              item={item}
              face={face}
              place={subtitle?.text ?? null}
              placeTitle={subtitle?.tooltip ?? null}
              stale={false}
              snoozing={{ snooze: () => {}, pick: () => {}, dialog: null }}
              unseen={false}
              selected={false}
              selecting={false}
              now={now}
              onSelect={() => {}}
              onAction={() => {}}
            />
          )
        })}
      </div>
    )
  }
})
