import { setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import {
  BotPanelFrame,
  botPanelPage,
  fixtureAutomation,
  fixtureCos,
  stubBotPanel
} from '../../component-fixtures/fixture-bot-panel'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  SUGGESTION_LIMITS,
  suggestionSource,
  type BotUpNext,
  type Suggestion
} from '../../../../shared/bots/bot-look-around'
import { BotUpNextSection } from './BotUpNextSection'

// The fixture frame pads 16px each side; these are the panel's own widths.
const panelWidth = (width: 260 | 350 | 420): number => width + 32

const now = Date.now()
const SEEN_AT = now - 60 * 60_000

const suggestion = (
  id: string,
  title: string,
  why: string,
  link?: string,
  isNew = false
): Suggestion => ({
  id,
  title,
  why,
  ask: title,
  link,
  source: link ? suggestionSource(link) : undefined,
  createdAt: isNew ? now : 1
})

const FIVE = [
  suggestion(
    's1',
    'Pre-review the checkout retry change',
    'Mara asked for your review 2 days ago; it blocks Friday’s release.',
    'https://github.com/orchard/orchard-web/pull/212',
    true
  ),
  suggestion(
    's2',
    'Draft the promised rollout note',
    'You told the launch channel it would be out this week.',
    'https://orchard.slack.com/archives/C0123456789/p1700000000000000'
  ),
  suggestion('s3', 'Triage', 'Short.', 'https://linear.app/orchard/issue/ENG-1', true),
  // A link with no known source: no logo, its title still on the others' edge.
  suggestion(
    's4',
    'Renew the docs domain before it lapses',
    'It expires Friday.',
    'https://example.com/dns'
  ),
  suggestion('s5', 'Write down the on-call handover', 'Nobody has since the rota changed.')
]

const upNext = (items: Suggestion[], running = false): BotUpNext => ({
  state: {
    running,
    runSessionId: running ? 'look-1' : undefined,
    lastLookedAt: now - 40 * 60_000,
    seenAt: SEEN_AT
  },
  items
})

const SERVER: ExecutionHostId = 'runtime:m4'
// Listed from a paired server, as that server's listing stamps it.
const serverBot = stampBotHost(SERVER, fixtureCos)

/** The page is reused, so each fixture sets whether the section is folded. Start is left unanswered:
 *  its answer opens the bot's Home, which a fixture has none of. */
const setup =
  (folded = false) =>
  (): void => {
    window.localStorage.setItem(
      'orca.bots.panelFolds',
      JSON.stringify(folded ? { [fixtureCos.id]: ['suggestions'] } : {})
    )
    stubBots([fixtureCos], undefined, {
      results: { 'bots.upNext.seen': {}, 'bots.suggestions.dismiss': {} }
    })
    const { runtime } = window.api
    Reflect.set(window.api, 'runtime', {
      ...runtime,
      call: (request: Parameters<typeof runtime.call>[0]) =>
        request.method === 'bots.suggestions.start' ? new Promise(() => {}) : runtime.call(request)
    })
  }

const press = (frame: HTMLElement, name: string): void =>
  frame.querySelector<HTMLElement>(`button[aria-label^="${name}"]`)?.click()

const showMore = (frame: HTMLElement): HTMLElement | null =>
  frame.querySelector<HTMLElement>('button[aria-expanded="false"]:not([aria-controls])')

// The bot panel's scroller (its container and padding), with its fieldset off while the bot's
// computer is offline; hover or Tab into a row to see Dismiss.
function Panel({
  bot = fixtureCos,
  items = FIVE,
  running = false
}: {
  bot?: Bot
  items?: Suggestion[]
  running?: boolean
}): React.JSX.Element {
  return (
    <div className="@container bg-sidebar py-3 pr-2 pl-3.5">
      <fieldset disabled={bot.hostId === SERVER} className="contents">
        <BotUpNextSection bot={bot} upNext={upNext(items, running)} />
      </fieldset>
    </div>
  )
}

export const one = defineFixture({
  width: panelWidth(350),
  setup: setup(),
  render: () => <Panel items={FIVE.slice(0, 1)} />
})

// One shown, the rest behind Show more, which says a hidden one is new.
export const five = defineFixture({
  width: panelWidth(350),
  setup: setup(),
  render: () => <Panel />
})

// GitHub, Slack, Linear, a link with no known source, and no link.
export const expanded = defineFixture({
  width: panelWidth(350),
  setup: setup(),
  render: () => <Panel />,
  interact: (frame) => showMore(frame)?.click()
})

// Keyboard focus in a row, as hover: Dismiss shows left of Start, over the title's end.
export const focused = defineFixture({
  width: panelWidth(350),
  setup: setup(),
  render: () => <Panel />,
  interact: (frame) => frame.querySelector<HTMLElement>('button[aria-label^="Dismiss"]')?.focus()
})

export const widest = defineFixture({
  width: panelWidth(420),
  setup: setup(),
  render: () => <Panel />,
  interact: (frame) => showMore(frame)?.click()
})

// 300px and under: the title takes two lines and the reason one.
export const narrow = defineFixture({
  width: panelWidth(260),
  setup: setup(),
  render: () => <Panel />,
  interact: (frame) => showMore(frame)?.click()
})

const LONGEST = suggestion(
  'long',
  'Reconcile the staging and production feature flag lists before the next release cut',
  'The two lists have drifted since the last cut: eleven flags are on in staging and off in production, three of them guard the new checkout retry path, and nobody owns the cleanup. The release checklist assumes they match, so the cut on Friday would ship with retries off for everyone outside staging, and the on-call rota would only find out from the first failed payment. '.padEnd(
    SUGGESTION_LIMITS.why,
    '.'
  ),
  'https://github.com/orchard/orchard-web/issues/1987',
  true
)

export const longest = defineFixture({
  width: panelWidth(350),
  setup: setup(),
  render: () => <Panel items={[LONGEST]} />
})

export const longestNarrow = defineFixture({
  width: panelWidth(260),
  setup: setup(),
  render: () => (
    <Panel
      items={[
        {
          ...LONGEST,
          title: `workspace_handoff_identity_${'a'.repeat(53)}`,
          why: `https://example.com/${'release_checkpoint_'.repeat(10)}`
        }
      ]}
    />
  )
})

export const folded = defineFixture({
  width: panelWidth(350),
  setup: setup(true),
  render: () => <Panel />
})

// A look running over listed rows: the header's spinner always shows.
export const looking = defineFixture({
  width: panelWidth(350),
  setup: setup(),
  render: () => <Panel running />
})

// The bot's paired server is disconnected: Start and Dismiss stay readable, off, and say why on hover.
export const offline = defineFixture({
  width: panelWidth(350),
  setup: () =>
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: SERVER, state: 'offline' }
      ],
      updateNeeded: []
    }),
  render: () => <Panel bot={serverBot} />
})

// Started with keyboard focus still in the rows: the line stays, and the count behind it.
export const drafted = defineFixture({
  width: panelWidth(350),
  setup: setup(),
  render: () => <Panel />,
  interact: (frame) => {
    showMore(frame)?.focus()
    press(frame, 'Start')
  }
})

// Dismissed, nothing sent yet: focus is on Undo.
export const dismissed = defineFixture({
  width: panelWidth(350),
  setup: setup(),
  render: () => <Panel />,
  interact: (frame) => press(frame, 'Dismiss')
})

const ITEMS = [
  makeTestBotItem(1, {
    title: 'Pick the release date',
    status: 'needs_you',
    question: { eventId: 'e1', text: 'Thursday or Friday?' },
    lastActivityAt: now - 12 * 60_000
  }),
  makeTestBotItem(2, {
    title: 'Prepare the 4.2 release notes',
    status: 'working',
    lastActivityAt: now - 25 * 60_000
  }),
  makeTestBotItem(3, {
    title: 'Check the installer on Windows',
    status: 'working',
    lastActivityAt: now - 60 * 60_000
  })
]

// In the bot's panel: after Needs you (or the line that nothing needs you), before In progress.
const inPanel = (items: BotItem[], width: 260 | 350 = 350) =>
  defineFixture({
    width: panelWidth(width),
    store: botPanelPage(true, null),
    setup: stubBotPanel(
      {
        workers: [],
        inProgress: [],
        completed: [],
        automations: [fixtureAutomation('a-check', 'Morning release check', 'FREQ=DAILY;BYHOUR=9')],
        waits: [],
        upNext: upNext(FIVE)
      },
      fixtureCos,
      [],
      items
    ),
    render: () => <BotPanelFrame />
  })

export const panel = inPanel(ITEMS)
export const panelNarrow = inPanel(ITEMS, 260)
export const panelNothingNeedsYou = inPanel(ITEMS.slice(1))
export const panelNoItems = inPanel([])
