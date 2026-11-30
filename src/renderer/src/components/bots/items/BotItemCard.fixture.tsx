// The whole item card in its pane, with invented keys, services, PRs and people: Needs you with 7 links,
// snoozed with 64 links, and done with a closing note.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent, BotItemLinkView } from '../../../../../shared/bots/bot-items'
import { BotItemPaneFrame } from './BotItemPane'
import { BotItemBody } from './BotItemView'
import type { BotItemWalkState } from './use-bot-item-walk'

const bot = { ...fixtureCos, name: 'Deploy Helper' }
// The fixture frame pads 16px a side: these are the pane's own widths plus that.
const PANE_340 = 372
const PANE_260 = 292
const asker = { kind: 'bot' as const, botId: bot.id, chatId: 'chat-release' }
const owner = { kind: 'owner' as const }
const DAY = 86_400_000
const created = (() => {
  const at = new Date(Date.now() - 2 * DAY)
  at.setHours(9, 12, 0, 0)
  return at.getTime()
})()
const min = (n: number): number => created + n * 60_000

const pr = (
  number: number,
  title: string,
  state: 'open' | 'merged',
  checks: string | null
): BotItemLinkView => ({
  kind: 'pr',
  ref: `acme/infra#${number}`,
  pr: {
    shown: true,
    ref: `acme/infra#${number}`,
    number,
    url: `https://github.com/acme/infra/pull/${number}`,
    state,
    checks,
    review: null,
    title,
    checkedAt: 1
  }
})
const worker = (ref: string, title: string, running: boolean): BotItemLinkView => ({
  kind: 'dispatch',
  ref,
  latest: null,
  title,
  state: running ? 'working' : 'completed',
  host: null,
  startedAt: min(2),
  settledAt: running ? null : min(300),
  report: null,
  pr: null
})

const seven = (running: boolean, prState: 'open' | 'merged'): BotItemLinkView[] => [
  worker('ctx_rotate', 'Rotate keys on staging', running),
  worker('ctx_audit', 'Audit old key usage', false),
  pr(2041, 'Rotate staging deploy keys', prState, 'success'),
  pr(2038, 'Move billing key to the secret store', prState, 'failure'),
  { kind: 'url', ref: 'https://linear.app/acme/issue/ACME-112/key-rotation-policy' },
  { kind: 'url', ref: 'https://docs.example.com/keys/rotation' },
  { kind: 'file', ref: 'notes/rotation-plan.md' }
]
const sixtyFour: BotItemLinkView[] = [
  ...seven(true, 'open'),
  ...Array.from({ length: 57 }, (_, i): BotItemLinkView => {
    switch (i % 6) {
      case 0:
        return pr(1990 - i, `Key check for service ${i + 1}`, i % 12 ? 'merged' : 'open', null)
      case 1:
        return { kind: 'file', ref: `notes/key-audit-${i + 1}.md` }
      case 2:
        return { kind: 'url', ref: `https://status.example.com/incidents/${400 + i}` }
      case 3:
        return worker(`ctx_scan_${i}`, `Scan service ${i + 1} for old keys`, false)
      case 4:
        return {
          kind: 'automation',
          ref: `auto_${i}`,
          name: i === 4 ? 'Wake at 9:00 tomorrow' : 'Weekly key check',
          active: i === 4
        }
      default:
        return { kind: 'url', ref: `https://github.com/acme/infra/issues/${870 + i}` }
    }
  })
]

const QUESTION = "Restart billing now, or wait for tonight's window?"
const ASK = {
  context:
    'Billing needs a restart to pick up the new key. In-flight jobs pause for about 30 seconds.',
  questions: [
    {
      prompt: QUESTION,
      options: [{ label: 'Restart now' }, { label: 'Wait for tonight' }],
      recommended: 0
    }
  ]
}

const base = makeTestBotItem(318, {
  title: 'Rotate the staging deploy keys before the freeze',
  description:
    "Rotate the deploy keys on all four staging services before Friday's freeze. Plan: [rotation-plan.md](notes/rotation-plan.md).",
  doneMeans:
    'All four services read the new key, the old keys are revoked, and the billing queue drained with no failures.',
  owner: { botId: bot.id, name: bot.name },
  chat: { id: 'chat-release', kind: 'chat', title: 'Release prep' },
  createdAt: created
})

const opening: BotItemEvent[] = [
  { id: 'e1', kind: 'made', actor: asker, data: {}, at: min(0) },
  {
    id: 'e2',
    kind: 'linked',
    actor: asker,
    data: { links: ['notes/rotation-plan.md'] },
    at: min(1)
  },
  {
    id: 'e3',
    kind: 'commented',
    actor: asker,
    data: {
      text: 'Staging keys rotated on 3 of 4 services. The billing service still reads the old key from its env file.'
    },
    at: min(50)
  },
  {
    id: 'e4',
    kind: 'status',
    actor: asker,
    data: { from: 'working', to: 'needs_you' },
    at: min(51)
  }
]
const question: BotItemEvent = {
  id: 'q1',
  kind: 'commented',
  actor: asker,
  data: { text: ASK.context, ask: ASK },
  at: min(51)
}
const answered: BotItemEvent[] = [
  ...opening,
  question,
  {
    id: 'e5',
    kind: 'commented',
    actor: owner,
    data: { text: 'Restart now.', answers: 'q1' },
    at: min(68)
  },
  {
    id: 'e6',
    kind: 'status',
    actor: asker,
    data: { from: 'needs_you', to: 'working', cause: 'answer' },
    at: min(69)
  }
]

const needsYou: BotItem = {
  ...base,
  status: 'needs_you',
  links: seven(true, 'open'),
  question: {
    eventId: 'q1',
    text: QUESTION,
    gist: ASK.context,
    decisions: [
      {
        question: QUESTION,
        replies: ASK.questions[0].options.map((option, index) => ({
          label: option.label,
          recommended: index === 0
        }))
      }
    ]
  }
}
const nextMonday = (() => {
  const at = new Date()
  at.setDate(at.getDate() + ((8 - at.getDay()) % 7 || 7))
  at.setHours(9, 0, 0, 0)
  return at.getTime()
})()
const snoozed: BotItem = {
  ...base,
  title: 'Rotate the staging and billing deploy keys before the release freeze on Friday',
  status: 'working',
  links: sixtyFour,
  snoozedUntil: nextMonday
}
const done: BotItem = {
  ...base,
  status: 'done',
  links: seven(false, 'merged'),
  closeNote: 'Rotated on all four; old keys revoked.'
}
const closing: BotItemEvent[] = [
  ...answered,
  {
    id: 'e7',
    kind: 'commented',
    actor: asker,
    data: { text: 'All four services read the new key. Old keys revoked at 2:10 PM.' },
    at: min(300)
  },
  {
    id: 'e8',
    kind: 'status',
    actor: owner,
    data: { from: 'working', to: 'done', note: done.closeNote },
    at: min(308)
  }
]

function walk(): BotItemWalkState {
  return {
    uid: base.uid,
    place: { index: 3, total: 12 },
    pending: false,
    failed: false,
    canStep: () => true,
    open: () => {},
    step: () => {},
    retry: () => {},
    markGone: () => {},
    close: () => null
  }
}

function Card({
  item,
  events,
  height
}: {
  item: BotItem
  events: BotItemEvent[]
  height: number
}): React.JSX.Element {
  return (
    <div className="flex flex-col bg-sidebar" style={{ height }}>
      <BotItemPaneFrame walk={walk()} offline={false} onBack={() => {}}>
        {({ comment, statusSlot, nav }) => (
          <BotItemBody
            commentRef={comment}
            statusSlot={statusSlot}
            nav={nav}
            bot={bot}
            item={item}
            view={{
              item,
              events,
              eventsRead: true,
              hasEarlier: true,
              failed: false,
              deleted: false,
              loadEarlier: () => {},
              retry: () => {}
            }}
          />
        )}
      </BotItemPaneFrame>
    </div>
  )
}

async function toTop(frame: HTMLElement): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 200))
  const scroller = frame.querySelector<HTMLElement>('.overflow-y-auto')
  if (scroller) {
    scroller.scrollTop = 0
    scroller.dispatchEvent(new Event('scroll'))
  }
  await new Promise((resolve) => setTimeout(resolve, 100))
}

/** Needs you, 7 links: a running worker, PRs with CI, Linear, a web link and a file. */
export const needsYou340 = defineFixture({
  width: PANE_340,
  render: () => <Card item={needsYou} events={[...opening, question]} height={1280} />,
  interact: toTop
})

/** Snoozed until Monday with 64 links, a long title, at the narrowest pane. */
export const snoozed260 = defineFixture({
  width: PANE_260,
  render: () => <Card item={snoozed} events={answered} height={1500} />,
  interact: toTop
})

/** "Show all 64", then the newest 50 with "Show 14 more of 64". */
export const snoozedAllLinks = defineFixture({
  ...snoozed260,
  width: PANE_340,
  render: () => <Card item={snoozed} events={answered} height={2400} />,
  interact: async (frame) => {
    await toTop(frame)
    ;[...frame.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.startsWith('Show all'))
      ?.click()
    await toTop(frame)
  }
})

/** Done, with its closing note; the answered question reads as a plain comment. */
export const closed340 = defineFixture({
  width: PANE_340,
  render: () => <Card item={done} events={closing} height={1400} />,
  interact: toTop
})

/** A short pane scrolled down: the title, meta line and back row stay pinned. */
export const pinnedScrolled = defineFixture({
  width: PANE_340,
  render: () => <Card item={needsYou} events={[...opening, question]} height={560} />,
  interact: async (frame) => {
    await toTop(frame)
    const scroller = frame.querySelector<HTMLElement>('.overflow-y-auto')
    if (scroller) {
      scroller.scrollTop = 420
      scroller.dispatchEvent(new Event('scroll'))
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})
