import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { BotItemBody } from './BotItemView'
import { BotItemRow } from './BotItemRow'

const now = Date.now()
const min = 60_000
const actor = { kind: 'bot' as const, botId: 'bot-a', chatId: 'chat-home' }

const question = 'Merge `acme/web#812` now, or wait for https://ci.example.com/runs/4411?'

const events: BotItemEvent[] = [
  {
    id: 'e1',
    kind: 'linked',
    actor,
    data: {
      links: [
        'pr:acme/web#812',
        'url:https://github.com/acme/web/issues/790',
        'url:https://docs.example.com/share-dialog/spec',
        'file:docs/share-dialog.md'
      ]
    },
    at: now - 30 * min
  },
  {
    id: 'e2',
    kind: 'commented',
    actor,
    data: {
      text: 'ask',
      ask: {
        context:
          'The fix for acme/web#790 is up: https://github.com/acme/web/pull/812. Preview at www.example.com/preview.',
        questions: [{ prompt: question, options: [{ label: 'Merge now' }, { label: 'Wait' }] }]
      }
    },
    at: now - 5 * min
  }
]

const item: BotItem = makeTestBotItem(6, {
  title: 'Ship the share dialog',
  status: 'needs_you',
  doneMeans: 'https://github.com/acme/web/pull/812 is merged.',
  question: {
    eventId: 'e2',
    text: question,
    gist: 'The fix is up and checks pass.',
    decisions: [
      {
        question,
        replies: [
          { label: 'Merge now', recommended: true },
          { label: 'Wait', recommended: false }
        ]
      }
    ]
  },
  waitingAsk: 'e2',
  links: [
    {
      kind: 'pr',
      ref: 'acme/web#812',
      pr: {
        shown: true,
        ref: 'acme/web#812',
        number: 812,
        url: 'https://github.com/acme/web/pull/812',
        state: 'open',
        checks: 'success',
        review: null,
        title: 'Share dialog: copy link',
        checkedAt: now
      }
    },
    {
      kind: 'url',
      ref: 'https://github.com/acme/web/issues/790',
      issue: { title: 'Share dialog loses the link', state: 'open' }
    }
  ],
  lastActivityAt: now - 5 * min
})

const waiting: BotItem = makeTestBotItem(7, {
  title: 'Release notes',
  status: 'waiting',
  wait: { text: 'Review on https://github.com/acme/web/pull/815', at: now - 40 * min },
  lastActivityAt: now - 40 * min
})

const done: BotItem = makeTestBotItem(8, {
  title: 'Flaky test',
  status: 'done',
  closeNote: 'Fixed in https://github.com/acme/web/pull/798',
  lastActivityAt: now - 90 * min,
  closedAt: now - 90 * min
})

function Body({ shown, history }: { shown: BotItem; history: BotItemEvent[] }): React.JSX.Element {
  return (
    <div data-right-sidebar-panel="" className="flex h-[760px] flex-col bg-sidebar">
      <BotItemBody
        bot={fixtureCos}
        item={shown}
        view={{
          item: shown,
          events: history,
          eventsRead: true,
          refreshed: true,
          hasEarlier: false,
          failed: false,
          deleted: false,
          loadEarlier: () => {},
          retry: () => {}
        }}
      />
    </div>
  )
}

const setup = (): void => stubBots([fixtureCos])

const store = {
  folderWorkspaces: [
    makeFolderWorkspace({
      id: fixtureCos.folderWorkspaceId,
      projectGroupId: 'bots',
      name: fixtureCos.name,
      folderPath: `/home/me/.orca/bots/${fixtureCos.folder}`
    })
  ]
}

// A Needs you item with a linked PR and issue: its header, activity and question card.
export const needsYou = defineFixture({
  width: 380,
  store,
  setup,
  render: () => <Body shown={item} history={events} />
})

// What a Waiting item waits on, and a closed item's note, each naming a PR.
export const waitingAndDone = defineFixture({
  width: 380,
  store,
  setup,
  render: () => (
    <div className="flex flex-col gap-2">
      <Body
        shown={waiting}
        history={[
          {
            id: 'w1',
            kind: 'status',
            actor,
            data: {
              from: 'working',
              to: 'waiting',
              note: 'Review on https://github.com/acme/web/pull/815'
            },
            at: now - 40 * min
          }
        ]}
      />
      <Body
        shown={done}
        history={[
          {
            id: 'd1',
            kind: 'status',
            actor,
            data: {
              from: 'working',
              to: 'done',
              note: 'Fixed in https://github.com/acme/web/pull/798'
            },
            at: now - 90 * min
          }
        ]}
      />
    </div>
  )
})

// The Needs you row's hover card, opened as keyboard focus opens it.
export const rowCard = defineFixture({
  width: 700,
  store,
  setup,
  render: () => (
    <div className="flex h-[300px] justify-end">
      <div data-right-sidebar-panel="" className="w-[340px] bg-sidebar p-1">
        <div role="list" className="@container">
          <BotItemRow
            item={item}
            bot={fixtureCos}
            stale={false}
            snoozing={{ snooze: () => {}, pick: () => {}, dialog: null }}
            unseen={false}
            selected={false}
            selecting={false}
            now={now}
            onSelect={() => {}}
            onAction={() => {}}
          />
        </div>
      </div>
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLElement>('[data-bot-item-open]')?.focus({ focusVisible: true })
    await new Promise((resolve) => setTimeout(resolve, 700))
  }
})
