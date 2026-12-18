import { defineFixture } from '../../component-fixtures/component-fixture'
import {
  BotPanelFrame,
  botPanelPage,
  fixtureChat,
  fixtureCos,
  stubBotPanel
} from '../../component-fixtures/fixture-bot-panel'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import type { BotActivity } from '../../../../shared/bots/bot-activity-model'
import type { BotChatTreeWorker } from '../../../../shared/bots/bot-chat-tree'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'

const MINUTE = 60_000
const now = Date.now()
const bot = { ...fixtureCos, name: 'Marketing - X-Manager' }

const DESCRIPTION =
  "Keeps the team's launch on track: plans the week, follows up on owners, drafts status updates, and makes sure every release detail has someone accountable before Friday."

const ACTIVITY: BotActivity = {
  workers: [],
  inProgress: [],
  completed: [],
  automations: [],
  waits: [],
  upNext: { state: { running: false, seenAt: 0 }, items: [] }
}

const RUNNING_WORKER: BotChatTreeWorker = {
  key: 'w1',
  title: 'Draft launch checklist',
  state: 'running',
  startedAt: now - 4 * MINUTE,
  dispatchId: 'w1'
}
const DONE_WORKER: BotChatTreeWorker = {
  key: 'w2',
  title: 'Collect owner updates',
  state: 'done',
  startedAt: now - 20 * MINUTE,
  settledAt: now - 10 * MINUTE,
  dispatchId: 'w2'
}
const HOME_CHAT = fixtureChat('home', 'Home Chat', {
  origin: 'home',
  tab: true,
  preview: 'Drafted the launch checklist and asked Priya to own the rollout note.',
  running: [RUNNING_WORKER],
  finished: [DONE_WORKER]
})
const CHATS = [
  HOME_CHAT,
  fixtureChat('side', 'Check the launch dates', { lastActiveAt: now - 25 * MINUTE })
]

const ITEMS: BotItem[] = Array.from({ length: 14 }, (_, index) =>
  makeTestBotItem(200 - index, {
    title: `Launch item ${index + 1}`,
    status: index < 4 ? 'needs_you' : 'working',
    lastActivityAt: now - (index + 1) * 7 * MINUTE
  })
)

/** The panel is `width` wide: the fixture pads 16 px on each side. */
const outer = (width: number): number => width + 32

/** Each bot's SOUL.md; every other read keeps the default bridge. */
function stubSoul(soul: string): void {
  const fs = window.api.fs
  Reflect.set(window.api, 'fs', {
    ...fs,
    readFile: (args: Parameters<typeof fs.readFile>[0]) =>
      args.filePath.endsWith('/SOUL.md')
        ? Promise.resolve({ content: soul, isBinary: false })
        : fs.readFile(args)
  })
}

/** No prompts waiting on paired servers; other runtime calls keep their stubs. */
function stubEmptyPairedAsks(): void {
  const runtime = window.api.runtime
  const call = runtime.call
  Reflect.set(window.api, 'runtime', {
    ...runtime,
    call: (request: Parameters<typeof call>[0]) =>
      request.method === 'pairedServerAsks.list'
        ? Promise.resolve({ ok: true, result: { cards: [] } })
        : request.method === 'pairedServerAsks.servers'
          ? Promise.resolve({ ok: true, result: { servers: [] } })
          : call(request)
  })
}

function stubHomePanel(soul: string, items: BotItem[] = []): () => void {
  return () => {
    stubBotPanel(ACTIVITY, bot, CHATS, items)()
    stubEmptyPairedAsks()
    stubSoul(soul)
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor<T extends Element = HTMLElement>(
  frame: HTMLElement,
  selector: string,
  timeout = 4000
): Promise<T> {
  const deadline = performance.now() + timeout
  for (;;) {
    const found = frame.querySelector<T>(selector)
    if (found) {
      return found
    }
    if (performance.now() >= deadline) {
      throw new Error(`Timed out waiting for ${selector}`)
    }
    await wait(50)
  }
}

function home({
  width,
  soul,
  hasDescription = true,
  items,
  afterLoad
}: {
  width: number
  soul: string
  hasDescription?: boolean
  items?: BotItem[]
  afterLoad?: (frame: HTMLElement) => Promise<void>
}) {
  return defineFixture({
    width: outer(width),
    store: botPanelPage(true, 'working'),
    setup: stubHomePanel(soul, items),
    interact: async (frame) => {
      await (hasDescription ? waitFor(frame, '[data-bot-description]') : wait(400))
      await afterLoad?.(frame)
    },
    render: () => (
      <div className={items ? 'flex h-[520px] flex-col *:min-h-0 *:flex-1' : undefined}>
        <BotPanelFrame />
      </div>
    )
  })
}

/** Home tab with a custom SOUL.md description while Home Chat has messages. */
export const custom = home({ width: 340, soul: DESCRIPTION })
export const customNarrow = home({ width: 260, soul: DESCRIPTION })
export const customBreakpoint = home({ width: 284, soul: DESCRIPTION })
export const customWideNarrow = home({ width: 320, soul: DESCRIPTION })

/** Empty, title-only and starter SOUL.md hide the description row. */
export const emptySoul = home({ width: 340, soul: '', hasDescription: false })
export const titleOnlySoul = home({
  width: 340,
  soul: '# Marketing - X-Manager\n',
  hasDescription: false
})
export const starterSoul = home({
  width: 340,
  soul: '# Marketing - X-Manager\n\nDescribe Old Name here: what it is for, how it talks, and what it must never do.\n',
  hasDescription: false
})

/** Two lines clamped at the narrow width, with the whole description on hover. */
export const narrowHoverTooltip = defineFixture({
  width: outer(260),
  store: botPanelPage(true, 'working'),
  setup: stubHomePanel(DESCRIPTION),
  interact: async (frame) => {
    const description = await waitFor(frame, '[data-bot-description]')
    description.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })
    )
    await wait(1100)
  },
  render: () => <BotPanelFrame />
})

/** ... and on keyboard focus. */
export const narrowFocusTooltip = defineFixture({
  width: outer(260),
  store: botPanelPage(true, 'working'),
  setup: stubHomePanel(DESCRIPTION),
  interact: async (frame) => {
    const description = await waitFor(frame, '[data-bot-description]')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    description.focus()
    await wait(400)
  },
  render: () => <BotPanelFrame />
})

/** The description in the pinned header while the item list scrolls under it. */
export const scrolled = home({
  width: 340,
  soul: DESCRIPTION,
  items: ITEMS,
  afterLoad: async (frame) => {
    const scroller = frame.querySelector<HTMLElement>('[data-bot-items-scroller]')
    if (scroller) {
      scroller.scrollTop = 140
    }
    await wait(300)
  }
})

/** A row focused after scrolling to the end lands below the taller pinned header. */
export const focusedRow = home({
  width: 340,
  soul: DESCRIPTION,
  items: ITEMS,
  afterLoad: async (frame) => {
    const scroller = frame.querySelector<HTMLElement>('[data-bot-items-scroller]')
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight
    }
    await wait(100)
    frame.querySelectorAll<HTMLElement>('[data-bot-item-open]')[1]?.focus({ focusVisible: true })
    await wait(300)
  }
})

/** The Chats tab's offline header keeps its old layout and shows no description. */
export const chatsOffline = defineFixture({
  width: outer(340),
  store: { ...botPanelPage(true, 'working'), rightSidebarTab: 'bot-chats' },
  setup: () => {
    stubHomePanel(DESCRIPTION)()
    setBotHostListing({ hosts: [{ hostId: 'local', state: 'offline' }], updateNeeded: [] })
  },
  interact: async () => {
    await wait(500)
  },
  render: () => <BotPanelFrame />
})
