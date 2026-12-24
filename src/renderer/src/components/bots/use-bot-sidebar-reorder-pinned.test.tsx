// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { isPinnedBotSidebarEntry } from '../../../../shared/bots/bot-sidebar-view'
import { MAIN_WINDOW_KEY } from '../../../../shared/window-ownership/window-claims'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { BotSidebarDragContext, BotSidebarDragFrame } from './BotSidebarDragFrame'
import { arrangeFolders, readFolderLayout, type FolderLayout } from './bot-sidebar-folders'
import { orderedByPreview } from './bot-sidebar-order-preview'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const ROW = 60

function entry(name: string, sidebarOrder: number, pinnedAt?: number) {
  const bot = makeTestBot({
    id: name,
    name,
    hostId: 'local',
    folderWorkspaceId: `home-${name}`,
    sidebarOrder,
    pinnedAt
  })
  const home = makeFolderWorkspace({ id: `home-${name}`, name })
  return { kind: 'bot' as const, id: `local/${name}`, bot, home }
}

// As listed: P and Q are pinned, though a and b hold the first places.
const ENTRIES = [
  entry('P', 2, 1),
  entry('Q', 3, 2),
  entry('a', 0),
  entry('b', 1),
  entry('c', 4),
  entry('d', 5)
]
const id = (name: string) => `local/${name}`

const LAYOUT: FolderLayout = {
  folders: [
    { id: 'f', name: 'Work', icon: 'Box', folded: false, keys: [id('Q'), id('a')] },
    { id: 'g', name: 'Home', icon: 'Box', folded: false, keys: [] }
  ],
  loose: []
}

const calls: { method: string; params: unknown }[] = []
const shown: (readonly string[])[] = []
const sent = (method: string) => calls.filter((call) => call.method === method)

function List(props: { manual?: boolean; layout?: FolderLayout; selected?: string[] }) {
  const { manual = true, layout, selected = [] } = props
  const listRef = useRef<HTMLDivElement>(null)
  const grouped = layout && arrangeFolders(ENTRIES, layout, manual, isPinnedBotSidebarEntry)
  const entries = grouped?.visible ?? ENTRIES
  const rows: readonly { id: string }[] = grouped?.rows ?? ENTRIES
  const selection = {
    selectedEntries: ENTRIES.filter(({ bot }) => selected.includes(bot.name)),
    clearSelection: () => {}
  }
  const drag = useBotSidebarReorder(
    entries,
    listRef,
    true,
    manual,
    (ids) => shown.push(ids),
    grouped && layout
      ? {
          layout,
          rows,
          order: ENTRIES.map((each) => each.id),
          visibleEntries: grouped.all,
          ...selection
        }
      : undefined,
    selection
  )
  return (
    <BotSidebarDragContext value={drag}>
      <div ref={listRef} data-testid="list">
        <output>{[...(drag.listDrag?.lifted.keys() ?? [])].join(' ')}</output>
        <div data-bot-rows="">
          {rows.map((row, index) => (
            <div key={row.id} data-bot-row={row.id}>
              {row.id.startsWith('folder:') ? (
                <div
                  data-bot-folder={row.id.slice('folder:'.length)}
                  data-testid={row.id}
                  data-project-group-header-drag-handle=""
                  onPointerDown={(event) => drag.onHandlePointerDown(event, row.id)}
                />
              ) : (
                <BotSidebarDragFrame id={row.id} dragIndex={index}>
                  <div data-testid={row.id} data-project-group-header-drag-handle="" />
                </BotSidebarDragFrame>
              )}
            </div>
          ))}
        </div>
      </div>
    </BotSidebarDragContext>
  )
}

/** Drags `from` to the middle of `over`'s row, or by `y`; `x` past the window leaves it. */
async function drag(from: string, over: string, { x = 100, y = ROW / 2 } = {}): Promise<string> {
  const row = (rowId: string) =>
    document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(rowId)}"]`)!
  const wrapper = (rowId: string) => row(rowId).closest<HTMLElement>('[data-bot-row]')!
  document.elementFromPoint = () => row(over)
  const send = (target: EventTarget, type: string, clientX: number, clientY: number) =>
    act(async () => {
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          buttons: type === 'pointerup' ? 0 : 1,
          pointerId: 7,
          pointerType: 'mouse',
          clientX,
          clientY,
          screenX: clientX,
          screenY: clientY
        })
      )
    })
  await send(row(from), 'pointerdown', 100, wrapper(from).offsetTop + ROW / 2)
  await send(window, 'pointermove', x, wrapper(over).offsetTop + y)
  const lifted = document.querySelector('output')!.textContent
  await send(window, 'pointerup', x, wrapper(over).offsetTop + y)
  return lifted
}

beforeEach(() => {
  calls.length = 0
  shown.length = 0
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(LAYOUT))
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('innerWidth', 1200)
  vi.stubGlobal('innerHeight', 800)
  vi.stubGlobal('api', {
    ui: { set: async () => {} },
    ownership: {
      windowKey: MAIN_WINDOW_KEY,
      windowKind: 'main',
      dropTarget: async () => null
    },
    runtime: {
      call: async (request: { method: string; params: unknown }) => {
        calls.push(request)
        const result = {
          bots: ENTRIES.map(({ bot }) => bot),
          botsEnabled: true,
          groups: [],
          bot: ENTRIES[0]!.bot,
          ok: true,
          windowKey: 'win-2'
        }
        return { ok: true, result }
      }
    }
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: async (_name: string, run: () => unknown) => run() }
  })
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
  const rowOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-bot-row]')
  const top = (el: HTMLElement) =>
    [...(rowOf(el)?.parentElement?.children ?? [])].indexOf(rowOf(el)!) * ROW
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return top(this)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(ROW)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return rowOf(this) ? new DOMRect(0, top(this), 240, ROW) : new DOMRect(0, 0, 260, 600)
  })
})

afterEach(() => {
  cleanup()
  setBotHostListing({ hosts: [], updateNeeded: [] })
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const orders = () => sent('bots.update').map(({ params }) => params)
const savedLayout = () => readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))

it('reorders an unpinned row among the unpinned, and not onto a pinned row', async () => {
  render(<List />)
  await drag(id('d'), id('P'), { y: 5 })
  expect(shown).toEqual([])
  await drag(id('d'), id('a'), { y: 5 })
  expect(shown).toEqual([['d', 'a', 'b', 'c'].map(id)])
  // The pinned hold 2 and 3; the rest move among their own places.
  await vi.waitFor(() =>
    expect(orders()).toEqual([
      { botId: 'd', updates: { sidebarOrder: 0 } },
      { botId: 'a', updates: { sidebarOrder: 1 } },
      { botId: 'b', updates: { sidebarOrder: 4 } },
      { botId: 'c', updates: { sidebarOrder: 5 } }
    ])
  )
})

it('saves both parts as shown when a drag switches the sort to Manual', async () => {
  render(<List manual={false} />)
  await drag(id('Q'), id('P'), { y: 5 })
  expect(shown).toEqual([['Q', 'P', 'a', 'b', 'c', 'd'].map(id)])
})

it('reorders a pinned row among the pinned with folders on, and files nothing', async () => {
  render(<List layout={LAYOUT} selected={['P', 'c']} />)
  await drag(id('P'), id('c'))
  expect(shown).toEqual([])
  await drag(id('P'), id('Q'), { y: 50 })
  expect(shown).toEqual([['Q', 'P'].map(id)])
  await vi.waitFor(() =>
    expect(orders()).toEqual([
      { botId: 'Q', updates: { sidebarOrder: 2 } },
      { botId: 'P', updates: { sidebarOrder: 3 } }
    ])
  )
  expect(savedLayout()).toEqual(LAYOUT)
})

it('moves a pinned row to another window as any row, with its selection', async () => {
  render(<List layout={LAYOUT} selected={['P', 'c']} />)
  await drag(id('P'), id('c'), { x: 1300 })
  await vi.waitFor(() =>
    expect(sent('window.claim')).toMatchObject([
      { params: { target: 'new-window', items: [{ botId: 'P' }, { botId: 'c' }] } }
    ])
  )
  expect(orders()).toEqual([])
  expect(savedLayout()).toEqual(LAYOUT)
})

it('leaves a pinned member behind when its folder goes to another window', async () => {
  render(<List layout={LAYOUT} />)
  await drag('folder:f', id('c'), { x: 1300 })
  await vi.waitFor(() =>
    expect(sent('window.claim')).toMatchObject([{ params: { item: { botId: 'a' } } }])
  )
})

it('files the unpinned rows of a selection only, and nothing onto a pinned row', async () => {
  render(<List layout={LAYOUT} selected={['P', 'c', 'd']} />)
  // Q is a member of Work, which a drop beside it would otherwise file into.
  await drag(id('c'), id('Q'))
  expect(savedLayout()).toEqual(LAYOUT)
  expect(await drag(id('c'), 'folder:g')).toBe(id('d'))
  await vi.waitFor(() =>
    expect(savedLayout().folders.map(({ keys }) => keys)).toEqual([
      ['Q', 'a'].map(id),
      ['c', 'd'].map(id)
    ])
  )
  expect(orders()).toEqual([])
})

it('keeps pinned rows first when a preview ranks an unpinned row ahead of one', () => {
  const entries: BotSidebarSelectionEntry[] = ENTRIES.slice(0, 4)
  const preview = ['P', 'b', 'Q', 'a'].map(id)
  expect(orderedByPreview(entries, preview).map((each) => each.id)).toEqual(
    ['P', 'Q', 'b', 'a'].map(id)
  )
})
