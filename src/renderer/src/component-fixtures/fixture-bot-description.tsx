// Shared stubs and layout checks for the bot Home tab description fixtures.
import { defineFixture } from './component-fixture'
import {
  BotPanelFrame,
  botPanelPage,
  fixtureChat,
  fixtureCos,
  stubBotPanel
} from './fixture-bot-panel'
import type { BotActivity } from '../../../shared/bots/bot-activity-model'
import type { BotChatTreeWorker } from '../../../shared/bots/bot-chat-tree'
import type { BotItem } from '../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../shared/bots/bot-item.test-fixture'

export const bot = { ...fixtureCos, name: 'Marketing - X-Manager' }

export const DESCRIPTION =
  "Keeps the team's launch on track: plans the week, follows up on owners, drafts status updates, and makes sure every release detail has someone accountable before Friday."

export const LONG_DESCRIPTION = `${Array.from(
  { length: 100 },
  (_, index) =>
    `Item ${index + 1}: the bot tracks owner updates, release notes, launch dates, and open risks for every workstream in this launch.`
).join(' ')} END-OF-LONG-SOUL-DESCRIPTION`

export const LONG_DESCRIPTION_MARKER = 'END-OF-LONG-SOUL-DESCRIPTION'

const MINUTE = 60_000
const now = Date.now()

export const ACTIVITY: BotActivity = {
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

export const CHATS = [
  HOME_CHAT,
  fixtureChat('side', 'Check the launch dates', { lastActiveAt: now - 25 * MINUTE })
]

export const ITEMS: BotItem[] = Array.from({ length: 14 }, (_, index) =>
  makeTestBotItem(200 - index, {
    title: `Launch item ${index + 1}`,
    status: index < 4 ? 'needs_you' : 'working',
    lastActivityAt: now - (index + 1) * 7 * MINUTE
  })
)

/** The panel is `width` wide: the fixture pads 16 px on each side. */
export const outer = (width: number): number => width + 32

/** Each bot's SOUL.md; every other read keeps the default bridge. */
export function stubSoul(soul: string): void {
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
export function stubEmptyPairedAsks(): void {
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

export function stubHomePanel(soul: string, items: BotItem[] = []): () => void {
  return () => {
    stubBotPanel(ACTIVITY, bot, CHATS, items)()
    stubEmptyPairedAsks()
    stubSoul(soul)
  }
}

export const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export async function waitFor<T extends Element = HTMLElement>(
  root: ParentNode,
  selector: string,
  timeout = 4000
): Promise<T> {
  const deadline = performance.now() + timeout
  for (;;) {
    const found = root.querySelector<T>(selector)
    if (found) {
      return found
    }
    if (performance.now() >= deadline) {
      throw new Error(`Timed out waiting for ${selector}`)
    }
    await wait(50)
  }
}

export async function waitForText(root: HTMLElement, text: string, timeout = 4000): Promise<void> {
  const deadline = performance.now() + timeout
  for (;;) {
    if (root.innerText.includes(text)) {
      return
    }
    if (performance.now() >= deadline) {
      throw new Error(`Timed out waiting for text: ${text}`)
    }
    await wait(50)
  }
}

export function setCaption(frame: HTMLElement, text: string): void {
  const caption = frame.querySelector<HTMLElement>('[data-bot-fixture-caption]')
  if (caption) {
    caption.textContent = text
  }
}

function within(inner: DOMRect, outerRect: DOMRect): boolean {
  return (
    inner.width > 0 &&
    inner.height > 0 &&
    inner.left >= outerRect.left - 0.5 &&
    inner.right <= outerRect.right + 0.5
  )
}

/** Narrow widths with items: the description, activity line, filter, gear and more all stay clear. */
export function assertNarrowWithItems(frame: HTMLElement, expectedCompact: boolean): void {
  const description = frame.querySelector<HTMLElement>('[data-bot-description]')
  const scroller = frame.querySelector<HTMLElement>('[data-bot-items-scroller]')
  if (!description || !scroller) {
    throw new Error('Missing description or scroller')
  }
  const row = description.previousElementSibling
  const panel = scroller.parentElement
  if (!(row instanceof HTMLElement) || !(panel instanceof HTMLElement)) {
    throw new Error('Missing header row or panel')
  }
  const nameContainer = Array.from(row.children).find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.classList.contains('min-w-0')
  )
  const actions = Array.from(row.children).find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.classList.contains('shrink-0')
  )
  const name = nameContainer?.querySelector<HTMLElement>('.truncate')
  if (!nameContainer || !actions || !name) {
    throw new Error('Missing name or actions in header')
  }
  const buttons = Array.from(actions.querySelectorAll<HTMLButtonElement>('button'))
  const filter = buttons[0]
  const gear = actions.querySelector<HTMLButtonElement>('[data-bot-panel-gear]')
  const more = buttons.at(-1)
  if (!filter || !gear || !more || buttons.length < 3) {
    throw new Error(`Expected filter, gear and more buttons, found ${buttons.length}`)
  }
  const gap = Number.parseFloat(getComputedStyle(row).columnGap)
  if ((gap === 6) !== expectedCompact) {
    throw new Error(`Unexpected header gap ${gap}px (compact expected: ${expectedCompact})`)
  }
  const panelRect = panel.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  const descRect = description.getBoundingClientRect()
  const nameRect = name.getBoundingClientRect()
  const controls = [filter, gear, more]
    .map((control) => control.getBoundingClientRect())
    .sort((a, b) => a.left - b.left)
  for (const rect of controls) {
    if (!within(rect, panelRect)) {
      throw new Error('A header control overflows the panel')
    }
  }
  for (let index = 1; index < controls.length; index += 1) {
    if (controls[index - 1].right > controls[index].left + 0.5) {
      throw new Error('Header controls overlap')
    }
  }
  if (nameRect.right > controls[0].left + 0.5) {
    throw new Error('Bot name overlaps header controls')
  }
  if (nameRect.width < 40 || !nameContainer.innerText.includes('Idle')) {
    throw new Error('Bot name or activity line squeezed or missing')
  }
  if (descRect.top < rowRect.bottom - 0.5 || !within(descRect, panelRect)) {
    throw new Error('Description overlaps the row or overflows the panel')
  }
  if (description.scrollWidth > description.clientWidth + 1) {
    throw new Error('Description overflows horizontally')
  }
  if (getComputedStyle(description).webkitLineClamp !== '2') {
    throw new Error('Description is not clamped to 2 lines')
  }
  if (description.scrollHeight <= description.clientHeight) {
    throw new Error('Description was not clamped in this scenario')
  }
  if (
    scroller.scrollWidth > scroller.clientWidth + 1 ||
    frame.scrollWidth > frame.clientWidth + 1
  ) {
    throw new Error('Horizontal overflow in panel')
  }
  const style = getComputedStyle(scroller)
  const contentWidth =
    scroller.clientWidth -
    Number.parseFloat(style.paddingLeft) -
    Number.parseFloat(style.paddingRight)
  setCaption(frame, `@container ${Math.round(contentWidth)} px · gap ${gap} px · controls clear`)
}

export function descriptionHome({
  width,
  soul,
  hasDescription = true,
  items,
  caption = false,
  afterLoad
}: {
  width: number
  soul: string
  hasDescription?: boolean
  items?: BotItem[]
  caption?: boolean
  afterLoad?: (frame: HTMLElement) => Promise<void> | void
}) {
  return defineFixture({
    width: outer(width),
    store: botPanelPage(true, 'working'),
    setup: stubHomePanel(soul, items),
    interact: async (frame) => {
      await (hasDescription ? waitFor(frame, '[data-bot-description]') : wait(400))
      await afterLoad?.(frame)
    },
    render: () => {
      const panel = items ? (
        <div className="flex h-[520px] flex-col *:min-h-0 *:flex-1">
          <BotPanelFrame />
        </div>
      ) : (
        <BotPanelFrame />
      )
      return caption ? (
        <div>
          {panel}
          <div data-bot-fixture-caption="" className="pt-1 text-2xs text-muted-foreground" />
        </div>
      ) : (
        panel
      )
    }
  })
}
