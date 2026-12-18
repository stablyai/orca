import { useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { Button } from '@/components/ui/button'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { groupBotItems } from '../../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { BotItemPaneFrame } from './BotItemPane'
import { BotItemsAllClear } from './BotItemsAllClear'
import { BotItemsView } from './BotItemsBoard'
import { useBotItemWalk } from './use-bot-item-walk'
import type { BotItemsViewMode } from './use-bot-items-view-mode'

const frame = (width: number) => ({
  width,
  store: {
    rightSidebarWidth: width,
    settings: { ...getDefaultSettings('fixture'), uiLanguage: 'en' as const }
  }
})
const now = Date.UTC(2026, 6, 14, 12)
const minute = 60_000
const maker = makeTestBot({ id: 'bot-a', name: 'Builder' })
const reviewer = makeTestBot({ id: 'bot-b', name: 'Reviewer' })
const members = {
  foldKey: 'sample-group',
  botOf: (item: BotItem) => (item.owner.botId === maker.id ? maker : reviewer),
  seenOf: () => 'e10',
  needBot: () => reviewer,
  placeOf: () => null
}

const rows = [
  makeTestBotItem(42, {
    status: 'needs_you',
    title: 'Choose the export format',
    question: {
      eventId: 'e11',
      text: 'Which format should we use?',
      gist: 'CSV or JSON?',
      decisions: [
        {
          question: 'Which format should we use?',
          replies: [
            { label: 'CSV', recommended: true },
            { label: 'JSON', recommended: false }
          ]
        }
      ]
    },
    othersLastEventId: 'e11',
    lastActivityAt: now - minute
  }),
  makeTestBotItem(41, {
    title: 'Refresh the welcome screen',
    othersLastEventId: 'e11',
    lastActivityAt: now - 6 * minute,
    links: [{ kind: 'pr', ref: 'sample/demo#17', pr: null }]
  }),
  makeTestBotItem(40, {
    title: 'Review the design notes',
    status: 'waiting',
    wait: { text: 'Design feedback', at: now - 9 * minute },
    lastActivityAt: now - 9 * minute
  }),
  makeTestBotItem(39, {
    title: 'Draft the launch checklist',
    status: 'planned',
    lastActivityAt: now - 60 * minute
  }),
  makeTestBotItem(38, { title: 'Update the setup guide', lastActivityAt: now - 8 * 1440 * minute }),
  makeTestBotItem(37, {
    title: 'Revisit the icon set',
    status: 'planned',
    snoozedUntil: now + 120 * minute,
    lastActivityAt: now - 120 * minute
  }),
  makeTestBotItem(28, {
    title: 'Recheck color contrast',
    status: 'working',
    snoozedUntil: now + 180 * minute,
    lastActivityAt: now - 90 * minute
  }),
  ...[
    'Check contrast',
    'Fix the empty state',
    'Test the new flow',
    'Polish settings',
    'Retire the old draft',
    'Rework the toolbar',
    'Add a chart',
    'Try another font'
  ].map((title, i) =>
    makeTestBotItem(36 - i, {
      title,
      status: i < 4 ? 'done' : 'canceled',
      lastActivityAt: now - (i + 1) * 90 * minute
    })
  )
]

function Sample({
  group = false,
  empty = false,
  quiet = false,
  waiting = true,
  initialMode = 'board',
  asks = false
}: {
  group?: boolean
  empty?: boolean
  quiet?: boolean
  waiting?: boolean
  initialMode?: BotItemsViewMode
  asks?: boolean
}) {
  const width = useAppStoreKey('rightSidebarWidth')
  const [mode, setMode] = useState(initialMode)
  const [focusUid, setFocusUid] = useState<string | null>(null)
  const [items, setItems] = useState<BotItem[]>(() =>
    empty
      ? []
      : rows
          .filter((item) => !quiet || (item.status !== 'needs_you' && item.status !== 'working'))
          .filter((item) => waiting || item.status !== 'waiting')
          .map((item) =>
            group && item.number % 2
              ? { ...item, owner: { botId: reviewer.id, name: reviewer.name } }
              : item
          )
  )
  const resume = (uid: string): void => {
    setItems((current) =>
      current.map((item) =>
        item.uid === uid
          ? { ...item, status: 'working', wait: null, question: null, lastActivityAt: now }
          : item
      )
    )
  }
  const groups = groupBotItems(items, 5, now, 'e10')
  const closedTotal = groups.closed.length
  const counts = empty ? {} : { done: 4, canceled: 4 }
  const walk = useBotItemWalk(
    { groups, closedTotal, closedEnded: true, loadMoreClosed: null },
    'sample-board',
    mode === 'board' ? counts : undefined
  )
  const open = items.find((item) => item.uid === walk.uid)
  return (
    <div
      style={{ width }}
      className="@container -mx-4 flex min-w-0 flex-col gap-3 bg-sidebar pl-3.5 pr-2 py-3"
    >
      {open ? (
        <BotItemPaneFrame
          walk={walk}
          offline={false}
          onBack={() => {
            setFocusUid(open.uid)
            walk.close()
          }}
        >
          {({ nav }) => (
            <>
              {nav}
              <h3>{open.title}</h3>
              {(open.status === 'waiting' || open.status === 'needs_you') && (
                <Button size="xs" variant="outline" onClick={() => resume(open.uid)}>
                  Resume work
                </Button>
              )}
            </>
          )}
        </BotItemPaneFrame>
      ) : (
        <BotItemsView
          showToolbar={mode === 'board' || !empty}
          mode={mode}
          setMode={setMode}
          bot={group ? members : maker}
          groups={groups}
          counts={counts}
          allClear={quiet ? <BotItemsAllClear groupName="Release crew" /> : null}
          closedTotal={closedTotal}
          seenEventId="e10"
          staleDays={5}
          now={now}
          focusUid={focusUid}
          onOpen={(item) => walk.open(item.uid)}
          onMoreClosed={null}
          asks={{
            needs: asks ? [{ kind: 'chat', key: 'sample-chat' }] : [],
            stoppedForSignIn: [],
            itemOf: () => null
          }}
        />
      )}
    </div>
  )
}

export const narrow = defineFixture({ ...frame(340), render: () => <Sample /> })
export const wide = defineFixture({ ...frame(760), render: () => <Sample /> })
export const empty = defineFixture({ ...frame(760), render: () => <Sample empty /> })
export const noWaiting = defineFixture({ ...frame(900), render: () => <Sample waiting={false} /> })
export const group = defineFixture({ ...frame(1100), render: () => <Sample group asks /> })
export const allClear = defineFixture({ ...frame(1100), render: () => <Sample group quiet /> })
export const minimum = defineFixture({ ...frame(220), render: () => <Sample asks /> })
export const list = defineFixture({ ...frame(360), render: () => <Sample initialMode="list" /> })
export const snoozed = defineFixture({
  ...frame(800),
  render: () => <Sample />,
  interact: (panel) => {
    panel.querySelector<HTMLButtonElement>('button[aria-label="Snoozed (2)"]')?.click()
  }
})
