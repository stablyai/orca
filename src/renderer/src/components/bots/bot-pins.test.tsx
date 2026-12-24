// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { useMemo, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readSidebarRevealTarget,
  useSidebarRevealUnavailableReason
} from '@/components/sidebar/sidebar-reveal-target-state'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { chatPaneKey } from '../../../../shared/agent-session/view/chat-pane-address'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/bot-sidebar-view'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useFolderAttention } from './bot-folder-attention'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { unfoldBotFolder } from './bot-folder-storage'
import { moveBotPin, saveBotPins, toggleBotPin } from './bot-pins'
import { readFolderLayout, type BotFolder } from './bot-sidebar-folders'
import { canRevealBotSidebarEntry } from './reveal-bot-sidebar-row'
import { useBotSidebarList } from './use-bot-sidebar-list'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const KEY = 'orca.botSidebarPins.v1'
const mocks = vi.hoisted(() => ({
  undo: [] as (() => void)[],
  errors: [] as string[],
  calls: [] as { method: string; params: Record<string, unknown> }[],
  bots: [] as Bot[]
}))
vi.mock('sonner', () => {
  const toast = (_text: string, options: { action: { onClick: () => void } }) =>
    mocks.undo.push(options.action.onClick)
  const error = (text: string) => mocks.errors.push(text)
  return { toast: Object.assign(toast, { error, info: () => {}, dismiss: () => {} }) }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_: unknown, method: string, params: Record<string, unknown>) => {
    mocks.calls.push({ method, params })
    return { ok: true, bots: mocks.bots, bot: mocks.bots[0], groups: [] }
  }
}))

type Entry = BotSidebarSelectionEntry
type BotFacts = Parameters<typeof makeTestBot>[0]
const bot = (id: string, at: number, facts: BotFacts = {}, host: ExecutionHostId = 'local') => ({
  kind: 'bot' as const,
  id: `${host}/${id}`,
  bot: stampBotHost(
    host,
    makeTestBot({
      id,
      name: id,
      folderWorkspaceId: `home-${id}`,
      sidebarOrder: at,
      createdAt: 100 - at,
      ...facts
    })
  ),
  home: makeFolderWorkspace({ id: `home-${id}`, name: id })
})
const folder = (id: string, members: string, folded = false): BotFolder => {
  const keys = [...members].map((name) => `local/${name}`)
  return { id, name: id, icon: 'Box', color: undefined, folded, keys }
}
const ENTRIES = [...'PkmUVW'].map((id, index) => bot(id, index))
const FOLDERS = [folder('G', 'k'), folder('F', 'Pm')]

const readPins = (): unknown => JSON.parse(localStorage.getItem(KEY) ?? 'null')
/** Another window's change. */
function putPins(keys: readonly string[], folded = false): void {
  localStorage.setItem(KEY, JSON.stringify({ keys, folded }))
  window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
}
function putFolders(folders: BotFolder[], loose = ['local/U', 'local/V', 'local/W']): void {
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify({ folders, loose }))
  window.dispatchEvent(new StorageEvent('storage', { key: BOT_FOLDER_KEY }))
}
function setView(view: Partial<typeof DEFAULT_BOT_SIDEBAR_VIEW>): void {
  useAppStore.setState({ botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, ...view } })
}

let atLock: (() => void) | null = null
const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
beforeEach(() => {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (_name: string, commit: () => boolean) => {
        await Promise.resolve()
        atLock?.()
        return commit()
      }
    }
  })
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  setView({ sortBy: 'manual' })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  atLock = null
  mocks.undo.length = mocks.errors.length = mocks.calls.length = 0
  localStorage.clear()
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
  mocks.bots = []
  publishBots([])
  setBotHostListing({ hosts: [], updateNeeded: [] })
  if (originalLocks) {
    Object.defineProperty(navigator, 'locks', originalLocks)
  } else {
    Reflect.deleteProperty(navigator, 'locks')
  }
})

/** A paused bot, hidden by Hide paused, whose worker is the open workspace. */
function openPausedWorker(): void {
  const owner = bot('P', 0, { paused: true })
  publishBots([owner.bot])
  const botOwner = { installationId: 'here', botId: 'P', how: 'created' as const }
  setView({ hidePausedBots: true })
  useAppStore.setState({
    folderWorkspaces: [owner.home],
    worktreesByRepo: { r: [makeWorktree({ id: 'r::/w', repoId: 'r', hostId: 'local', botOwner })] },
    activeView: 'terminal',
    activeWorktreeId: 'r::/w',
    activeWorkspaceKey: null,
    activeWorkspaceExecutionHostId: 'local'
  })
}

// First in the file: it needs a window that has not loaded its pins yet.
it('finds a paused pin’s worker before any list mounts, but only in the main desktop window', () => {
  openPausedWorker()
  localStorage.setItem(KEY, JSON.stringify({ keys: ['local/P'], folded: false }))
  const hidden = { section: 'none', reason: 'bot-hidden' }
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  expect(readSidebarRevealTarget()).toEqual(hidden)
  vi.unstubAllGlobals()
  vi.stubGlobal('api', { ownership: { windowKind: 'bot', windowKey: 'win-2' } })
  expect(readSidebarRevealTarget()).toEqual(hidden)
  vi.unstubAllGlobals()
  expect(readSidebarRevealTarget()).toMatchObject({
    section: 'bots',
    entryKey: 'local/P',
    worker: { id: 'r::/w' }
  })
  useAppStore.setState({ botsVisibleHostIds: ['runtime:other'] })
  expect(readSidebarRevealTarget()).toEqual(hidden)
  useAppStore.setState({ botsVisibleHostIds: null })
})

it('updates “Reveal current” when only the pins change', () => {
  openPausedWorker()
  const { result } = renderHook(() => useSidebarRevealUnavailableReason())
  expect(result.current).toBe('bot-hidden')
  act(() => toggleBotPin('local/P', 'P', true))
  expect(result.current).toBeNull()
  act(() => putPins([]))
  expect(result.current).toBe('bot-hidden')
  act(() => putPins(['local/P']))
  expect(result.current).toBeNull()
  localStorage.clear()
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: null })))
  expect(result.current).toBe('bot-hidden')
})

describe('saving', () => {
  it('keeps unreadable data aside, and publishes nothing when a save fails', () => {
    localStorage.setItem(KEY, '{"keys":7}')
    toggleBotPin('local/a', 'a', true)
    expect(localStorage.getItem(`${KEY}.invalid`)).toBe('{"keys":7}')
    expect(readPins()).toEqual({ keys: ['local/a'], folded: false })

    const { result } = renderHook(() => useSidebarList([bot('a', 0), bot('b', 1)]))
    const getItem = (key: string) => (key === KEY ? '{"keys":["local/a"]}' : null)
    vi.stubGlobal('localStorage', {
      getItem,
      setItem: () => {
        throw new Error('full')
      }
    })
    act(() => toggleBotPin('local/b', 'b', false))
    expect(result.current.pinned?.listed).toEqual(['local/a'])
    expect(mocks.errors).toHaveLength(1)
    expect(mocks.undo).toHaveLength(1)
  })

  it('ends Undo once the pins change, even back to the same ones, but not on a fold', () => {
    putPins(['local/a'])
    toggleBotPin('local/b', 'b', false)
    putPins(['local/c'])
    putPins(['local/a', 'local/b'])
    mocks.undo[0]!()
    expect(readPins()).toEqual({ keys: ['local/a', 'local/b'], folded: false })

    toggleBotPin('local/a', 'a', false)
    saveBotPins(() => ({ folded: true }))
    mocks.undo[1]!()
    expect(readPins()).toEqual({ keys: ['local/a', 'local/b'], folded: true })
  })

  it('opens a folded Pinned for its first row only', () => {
    putPins(['local/gone'], true)
    toggleBotPin('local/a', 'a', true)
    expect(readPins()).toEqual({ keys: ['local/gone', 'local/a'], folded: false })
    putPins(['local/a'], true)
    toggleBotPin('local/b', 'b', false)
    expect(readPins()).toEqual({ keys: ['local/a', 'local/b'], folded: true })
  })

  it('moves a pin past the listed ones while hidden pins keep their slots', () => {
    putPins(['a', 'hidden', 'b', 'c'])
    moveBotPin(['a', 'b', 'c'], 'c', 0)
    expect(readPins()).toMatchObject({ keys: ['c', 'hidden', 'a', 'b'] })
  })
})

const useSidebarList = (entries: Entry[]) => useBotSidebarList(entries, null, null, false, true)
const shown = (list: ReturnType<typeof useSidebarList>): string =>
  list.rows.map(({ id }) => id.replace('local/', '').replace('folder:', '/')).join(' ')

describe('placing', () => {
  it('lists each pin once, above the rest, and nothing changes without one', () => {
    putFolders(FOLDERS)
    const { result } = renderHook(() => useSidebarList(ENTRIES))
    expect(shown(result.current)).toBe('/G k /F P m U V W')
    act(() => putPins(['local/P', 'folder:F', 'local/gone', 'local/W']))
    expect(shown(result.current)).toBe('P /F m W /G k U V')
    expect(result.current.topCount).toBe(4)
    expect(result.current.folderOf('local/P')).toBeUndefined()
    act(() => putPins(['local/P', 'folder:F', 'local/W'], true))
    expect(shown(result.current)).toBe('/G k U V')
    act(() => putPins(['local/gone']))
    expect(shown(result.current)).toBe('/G k /F P m U V W')
    expect(result.current.pinned).toBeNull()
  })

  it('keeps a pinned bot listed that Hide paused or Hide sleeping would drop', () => {
    const entries = [bot('a', 0, { paused: true }), bot('b', 1, { paused: true }), bot('c', 2)]
    putPins(['local/a'])
    setView({ sortBy: 'manual', hidePausedBots: true })
    const { result } = renderHook(() => useSidebarList(entries))
    expect(shown(result.current)).toBe('a c')
    act(() => setView({ sortBy: 'manual', hideSleepingBots: true }))
    expect(shown(result.current)).toContain('a')
    expect(shown(result.current)).not.toContain('b')
  })
})

it('counts each waiting decision once in a folded Pinned, and again when its host returns', async () => {
  const room = (id: string): BotGroup['members'] => [{ botId: 'ada', sessionId: id }]
  const group: BotGroup = {
    id: 'crew',
    name: 'crew',
    hostId: 'local',
    folderWorkspaceId: 'home-crew',
    folder: 'crew',
    members: room('main'),
    revision: 1,
    replyMode: { kind: 'all' },
    createdAt: 1
  }
  const crew: Entry = { kind: 'group', id: 'local/crew', group, home: ENTRIES[0]!.home }
  const away = bot('far', 1, {}, 'runtime:away')
  const asker = bot('ada', 2, { chatSessionId: 'ada' })
  const entries = [crew, away, asker]
  const hosts = (state: 'live' | 'offline'): void => {
    const listed = [{ hostId: 'local' as const, state: 'live' as const }]
    setBotHostListing({
      hosts: [...listed, { hostId: 'runtime:away', state }],
      updateNeeded: []
    })
  }
  const answer = (needsYou: Record<string, number>) => ({
    threadReplies: true,
    webhooks: undefined,
    needsYou
  })
  hosts('live')
  publishBots([away.bot], answer({ far: 2 }), 'runtime:away')
  putFolders([{ ...folder('F', ''), keys: ['local/crew'] }], [])
  putPins(['local/crew', 'folder:F', 'runtime:away/far', 'local/ada'], true)
  const { result } = renderHook(() => {
    const list = useSidebarList(entries)
    return useFolderAttention(list.pinned?.reached ?? [], list.permissions, true).count
  })
  const status = (session: string, state: 'waiting' | 'working') => {
    const { setAgentStatus } = useAppStore.getState()
    const said = { state, prompt: 'x', agentType: 'claude' as const }
    const place = { tabId: session, worktreeId: `folder:home-${session}` }
    act(() => setAgentStatus(chatPaneKey(session), said, 'x', undefined, place))
  }
  expect(result.current).toBe(2)
  // The group is pinned twice over, by itself and with its folder.
  status('main', 'waiting')
  expect(result.current).toBe(3)
  status('main', 'working')
  expect(result.current).toBe(2)
  act(() => hosts('offline'))
  expect(result.current).toBe(0)
  act(() => hosts('live'))
  expect(result.current).toBe(2)

  // With no folder at all, a folded Pinned still follows a bot's permission request.
  act(() => localStorage.removeItem(BOT_FOLDER_KEY))
  act(() => void window.dispatchEvent(new StorageEvent('storage', { key: BOT_FOLDER_KEY })))
  status('ada', 'waiting')
  expect(result.current).toBe(3)
  status('ada', 'working')
  expect(result.current).toBe(2)
})

it('opens Pinned for a reveal of its own rows only', async () => {
  const now = (): boolean => true
  putFolders([folder('G', 'k', true), folder('F', 'Pm', true)])
  putPins(['local/P', 'folder:G'], true)
  expect(unfoldBotFolder('local/U', now)).toBe(false)
  expect(readPins()).toMatchObject({ folded: true })
  // P is drawn in Pinned, so its folder stays folded.
  expect(unfoldBotFolder('local/P', now)).toBe(true)
  await act(async () => {})
  expect(readPins()).toMatchObject({ folded: false })
  expect(foldedFolders()).toEqual([true, true])
  saveBotPins(() => ({ folded: true }))
  expect(unfoldBotFolder('local/k', now)).toBe(true)
  await act(async () => {})
  expect(readPins()).toMatchObject({ folded: false })
  expect(foldedFolders()).toEqual([false, true])

  setView({ hidePausedBots: true })
  useAppStore.setState({ sidebarOpen: true })
  const paused = { kind: 'bot' as const, hostId: 'local' as const, paused: true }
  expect(canRevealBotSidebarEntry(paused, 'local/P')).toBe(true)
  expect(canRevealBotSidebarEntry(paused, 'local/U')).toBe(false)
})
const readFolders = () => readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
const foldedFolders = (): boolean[] => readFolders().folders.map(({ folded }) => folded)

const ROW = 40
function List({ entries, selected }: { entries: Entry[]; selected: string }) {
  const listRef = useRef<HTMLDivElement>(null)
  const list = useSidebarList(entries)
  const picked = useMemo(
    () => entries.filter(({ id }) => selected.includes(id.replace('local/', ''))),
    [entries, selected]
  )
  const selection = { selectedEntries: picked, clearSelection }
  const drag = useBotSidebarReorder(
    list.entries,
    listRef,
    true,
    list.manual,
    list.showOrder,
    list.grouped
      ? {
          layout: list.layout,
          rows: list.rows,
          order: entries.map(({ id }) => id),
          visibleEntries: list.arranged,
          ...selection
        }
      : undefined,
    selection,
    entries,
    list.pinned?.listed
  )
  const lifted = drag.listDrag?.lifted
  return (
    <div ref={listRef} data-list="">
      <div data-bot-rows="">
        {list.rows.map(({ id }, index) => {
          if (lifted?.has(id)) {
            return null
          }
          const down = (event: React.PointerEvent<HTMLElement>): void =>
            drag.onHandlePointerDown(event, id)
          const own = list.pinned?.own.has(id)
          return (
            <div key={id} data-bot-row={id}>
              {id.startsWith('folder:') ? (
                <div data-bot-folder={id.slice(7)} data-place="">
                  <div
                    data-bot-folder-header=""
                    data-project-group-header-drag-handle=""
                    onPointerDown={down}
                  />
                </div>
              ) : (
                <div data-bot-parent-folder={list.folderOf(id)?.id}>
                  <div
                    data-place=""
                    data-bot-sidebar-entry={id}
                    data-project-group-header-id={id}
                    data-project-group-header-index={index - list.topCount}
                    data-project-group-header-bucket={own ? 'bot-pins' : 'root'}
                    data-project-group-header-drag-handle=""
                    onPointerDown={down}
                  />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
const clearSelection = (): void => {}

describe('dropping', () => {
  const rowEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-bot-row]')]
  const frames: FrameRequestCallback[] = []
  const indexOf = (el: HTMLElement): number => rowEls().indexOf(el.closest('[data-bot-row]')!)
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const index = indexOf(this)
      return index === -1
        ? new DOMRect(0, 0, 200, rowEls().length * ROW)
        : new DOMRect(0, index * ROW, 200, ROW)
    })
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return Math.max(0, indexOf(this)) * ROW
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(ROW)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(ENTRIES.length * ROW)
    // Run once per move: autoscroll re-arms every frame, so act() would never go idle.
    frames.length = 0
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
    vi.stubGlobal('api', { ui: { set: async () => {} } })
    vi.spyOn(document, 'elementFromPoint').mockImplementation(
      (_x, y) => rowEls()[Math.floor(y / ROW)]?.querySelector('[data-place]') ?? null
    )
    putFolders(FOLDERS)
    putPins(['local/P', 'folder:G'])
  })

  /** Shown: P, G, k, F, m, U, V, W. `part` is how far down the row the pointer is. */
  async function drop(grabbed: string, selected: string, over: string, part: number, mid?: string) {
    const view = render(<List entries={ENTRIES} selected={selected} />)
    const idOf = (name: string): string =>
      /^[GF]$/.test(name) ? `folder:${name}` : `local/${name}`
    const rowOf = (name: string): HTMLElement =>
      rowEls().find((row) => row.dataset.botRow === idOf(name))!
    const pointer = { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 5 }
    const from = indexOf(rowOf(grabbed)) * ROW + ROW / 2
    const move = async (clientY: number): Promise<void> => {
      await act(async () => void fireEvent.pointerMove(window, { ...pointer, clientY }))
      await act(async () => frames.splice(0).forEach((frame) => frame(16)))
    }
    await act(async () => {
      const handle = '[data-project-group-header-drag-handle]'
      fireEvent.pointerDown(rowOf(grabbed).querySelector(handle)!, { ...pointer, clientY: from })
    })
    // Out and back, so a drop on the grabbed row's own slot is still a drag.
    await move(from + 25)
    // The rows in hand have left the list, so the others stand elsewhere now.
    const to = (indexOf(rowOf(over)) + part) * ROW
    await move(to)
    if (mid) {
      const left = ENTRIES.filter(({ id }) => id !== idOf(mid))
      await act(async () => view.rerender(<List entries={left} selected={selected} />))
    }
    await act(async () => {
      fireEvent.pointerUp(window, { ...pointer, buttons: 0, clientY: to })
    })
    view.unmount()
    return saved()
  }
  const names = (keys: readonly string[]): string =>
    keys
      .filter((key) => !key.startsWith('folder:'))
      .map((key) => key.replace('local/', ''))
      .join('')
  /** Members of G, members of F, then the loose order. */
  function saved(): string {
    const { folders, loose } = readFolders()
    return [...folders.map(({ keys }) => names(keys)), names(loose)].join(' ')
  }
  const SAME = 'k Pm UVW'
  const sort = (): string => useAppStore.getState().botSidebarView.sortBy

  it.each([
    // Beside a loose row or a member, pins stay where they are filed.
    { grab: 'P', over: 'W', part: 0.9, manual: 'k Pm VWU' },
    { grab: 'U', over: 'W', part: 0.9, manual: 'k Pm VWU' },
    { grab: 'P', over: 'm', part: 0.9, manual: 'k PmU VW' },
    { grab: 'U', over: 'm', part: 0.9, manual: 'k PmU VW' },
    { grab: 'U', over: 'k', part: 0.1, manual: 'Uk Pm VW', recent: 'kU Pm VW' },
    // The middle of a folder files every row.
    { grab: 'P', over: 'F', part: 0.5, manual: 'k PmU VW' },
    { grab: 'P', over: 'G', part: 0.5, manual: 'kPU m VW' },
    { grab: 'U', over: 'G', part: 0.5, manual: 'kPU m VW' },
    // The edge of a pinned folder files from an unpinned row only.
    { grab: 'U', over: 'G', part: 0.05, manual: 'kPU m VW' },
    { grab: 'P', over: 'G', part: 0.05, manual: SAME },
    // Beside a pin, and back over the pin's own slot, nothing moves.
    { grab: 'U', over: 'P', part: 0.1, manual: SAME },
    { grab: 'P', over: 'P', part: 0.9, manual: SAME }
  ])(
    'a pin and a loose row, by $grab onto $over at $part',
    async ({ grab, over, part, manual, recent = manual }) => {
      expect(await drop(grab, 'PU', over, part)).toBe(manual)
      putFolders(FOLDERS)
      setView({ sortBy: 'recent' })
      expect(await drop(grab, 'PU', over, part)).toBe(recent)
      expect(sort()).toBe(over === 'W' ? 'manual' : 'recent')
      expect(readPins()).toEqual({ keys: ['local/P', 'folder:G'], folded: false })
    }
  )

  it('pins alone have no place beside a row, but can be filed', async () => {
    putPins(['local/P', 'local/V', 'folder:G'])
    expect(await drop('P', 'PV', 'W', 0.9)).toBe(SAME)
    expect(await drop('P', 'PV', 'F', 0.5)).toBe('k PmV UW')
  })

  it('when the target leaves mid-drag, only an unpinned row falls back beside its neighbor', async () => {
    expect(await drop('P', 'PU', 'W', 0.1, 'W')).toBe(SAME)
    expect(await drop('U', 'PU', 'W', 0.1, 'W')).toBe('k Pm VUW')
  })

  it.each([
    { name: 'a moving row was pinned', at: 'W', part: 0.9, pins: ['P', 'U'] },
    { name: 'the row beside it was pinned', at: 'W', part: 0.9, pins: ['P', 'W'] },
    { name: 'the grabbed row was pinned', at: 'G', part: 0.05, pins: ['P', 'U'] },
    { name: 'the folder was unpinned', at: 'G', part: 0.05, pins: ['P'], unpin: true },
    { name: 'a row that stayed was unpinned', at: 'W', part: 0.9, pins: [] }
  ])('saves nothing if $name while the save waited', async ({ at, part, pins, unpin }) => {
    setView({ sortBy: 'recent' })
    const keys = pins.map((id) => `local/${id}`)
    atLock = () => putPins(unpin ? keys : [...keys, 'folder:G'])
    expect(await drop('U', 'PU', at, part)).toBe(SAME)
    expect(sort()).toBe('recent')
  })

  it('still saves if pins it does not touch changed while the save waited', async () => {
    atLock = () => putPins(['local/P', 'folder:G', 'local/V'])
    expect(await drop('U', 'PU', 'W', 0.9)).toBe('k Pm VWU')
    putFolders(FOLDERS)
    putPins(['local/P', 'folder:G'])
    expect(await drop('U', 'PU', 'G', 0.05)).toBe('kPU m VW')
  })

  it('one pin moves among pins, files into a folder’s middle, and has no other place', async () => {
    expect(await drop('P', '', 'k', 0.5)).toBe(SAME)
    expect(readPins()).toMatchObject({ keys: ['folder:G', 'local/P'] })
    putPins(['local/P', 'folder:G'])
    for (const [over, part] of [
      ['m', 0.5],
      ['F', 0.05],
      ['W', 0.9]
    ] as const) {
      expect(await drop('P', '', over, part)).toBe(SAME)
    }
    expect(readPins()).toMatchObject({ keys: ['local/P', 'folder:G'] })
    expect(await drop('P', '', 'G', 0.5)).toBe('kP m UVW')
    expect(await drop('U', '', 'P', 0.9)).toBe('kP m UVW')
    expect(await drop('U', '', 'G', 0.05)).toBe('kPU m VW')
  })

  it.each([false, true])(
    'without folders, a loose row moves and the pin keeps its saved place (Pinned folded: %s)',
    async (folded) => {
      localStorage.removeItem(BOT_FOLDER_KEY)
      window.dispatchEvent(new StorageEvent('storage', { key: BOT_FOLDER_KEY }))
      putPins(['local/V'], folded)
      mocks.bots = ENTRIES.map((entry) => entry.bot)
      publishBots(mocks.bots)
      await drop('U', '', 'W', 0.9)
      await vi.waitFor(() =>
        expect(mocks.calls.map(({ method }) => method)).toContain('bots.update')
      )
      const orders = new Map(ENTRIES.map((_, at) => [[...'PkmUVW'][at]!, at]))
      for (const { params } of mocks.calls.filter(({ method }) => method === 'bots.update')) {
        orders.set(
          String(params.botId),
          Number(Reflect.get(Object(params.updates), 'sidebarOrder'))
        )
      }
      const order = [...orders].sort((a, b) => a[1] - b[1]).map(([id]) => id)
      expect(order.join('')).toBe('PkmWVU')
      expect(readPins()).toEqual({ keys: ['local/V'], folded })
    }
  )
})
