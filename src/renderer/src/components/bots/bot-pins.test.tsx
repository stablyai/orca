// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useMemo, useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { WorktreeTitleInlineRename } from '@/components/sidebar/workspace-card/identity/WorktreeTitleInlineRename'
import { TooltipProvider } from '@/components/ui/tooltip'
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
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/sidebar/bot-sidebar-view'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { useFolderAttention } from './folders/bot-folder-attention'
import { BOT_FOLDER_KEY } from './folders/bot-folder-preference'
import { unfoldBotFolder } from './folders/bot-folder-storage'
import { hydrateBotPins, moveBotPin, saveBotPins, toggleBotPin } from './bot-pins'
import { isFolderKey, readFolderLayout, rootOrder } from './folders/bot-sidebar-folders'
import type { BotFolder } from './folders/bot-sidebar-folders'
import { canRevealBotSidebarEntry } from './sidebar/reveal-bot-sidebar-row'
import { BotFolderProvider } from './folders/BotFolderProvider'
import { BotFolderRow } from './folders/BotFolderRow'
import { BotGroupRow } from './BotGroupRow'
import { BotSidebarDragContext, BotSidebarDragFrame } from './sidebar/ordering/BotSidebarDragFrame'
import { BotSidebarRow } from './sidebar/rows/BotSidebarRow'
import { BotSidebarVirtualRows } from './sidebar/rows/BotSidebarVirtualRows'
import { useBotSidebarList } from './sidebar/use-bot-sidebar-list'
import { useBotSidebarReorder } from './sidebar/ordering/use-bot-sidebar-reorder'
import { useBotSidebarSelection } from './sidebar/ordering/use-bot-sidebar-selection'
import type { BotSidebarSelectionEntry } from './sidebar/ordering/use-bot-sidebar-selection'

const KEY = 'orca.botSidebarPins.v1'
type BotUpdate = { botId: string; updates: { sidebarOrder: number } }
type Call = { method: string; params: BotUpdate }
type Mocks = { undo: (() => void)[]; errors: string[]; calls: Call[]; bots: Bot[] }
const mocks = vi.hoisted((): Mocks => ({ undo: [], errors: [], calls: [], bots: [] }))
vi.mock('sonner', () => {
  const toast = (_text: string, options: { action: { onClick: () => void } }) =>
    mocks.undo.push(options.action.onClick)
  const error = (text: string) => mocks.errors.push(text)
  return { toast: Object.assign(toast, { error, info: () => {}, dismiss: () => {} }) }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_: unknown, method: string, params: BotUpdate) => {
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
const CREW = {
  kind: 'group' as const,
  id: 'local/crew',
  group: {
    id: 'crew',
    name: 'crew',
    hostId: 'local' as const,
    folderWorkspaceId: 'home-crew',
    folder: 'crew',
    members: [{ botId: 'ada', sessionId: 'main' }],
    revision: 1,
    replyMode: { kind: 'all' as const },
    createdAt: 1
  },
  home: makeFolderWorkspace({ id: 'home-crew', name: 'crew' })
}
/** What a host says needs the owner, by bot. */
const answer = (needsYou: Record<string, number>) => ({
  threadReplies: true,
  webhooks: undefined,
  needsYou
})
const ENTRIES = [...'PkmUVW'].map((id, index) => bot(id, index))
const FOLDERS = [folder('G', 'k'), folder('F', 'Pm')]

const readPins = (): unknown => JSON.parse(localStorage.getItem(KEY) ?? 'null')
const changed = (key: string | null): void =>
  void window.dispatchEvent(new StorageEvent('storage', { key }))
/** Another window's change. */
function putPins(keys: readonly string[], folded = false): void {
  hydrateBotPins()
  localStorage.setItem(KEY, JSON.stringify({ keys, folded }))
  changed(KEY)
}
function putFolders(folders: BotFolder[], loose = ['local/U', 'local/V', 'local/W']): void {
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify({ folders, loose }))
  changed(BOT_FOLDER_KEY)
}
function setView(view: Partial<typeof DEFAULT_BOT_SIDEBAR_VIEW>): void {
  useAppStore.setState({ botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, ...view } })
}

let atLock: (() => void) | null = null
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
  changed(null)
  mocks.bots = []
  publishBots([])
  setBotHostListing({ hosts: [], updateNeeded: [] })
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
  const worker = { section: 'bots', entryKey: 'local/P', worker: { id: 'r::/w' } }
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  expect(readSidebarRevealTarget()).toEqual(hidden)
  vi.unstubAllGlobals()
  vi.stubGlobal('api', { ownership: { windowKind: 'bot', windowKey: 'win-2' } })
  expect(readSidebarRevealTarget()).toEqual(hidden)
  vi.unstubAllGlobals()
  expect(readSidebarRevealTarget()).toMatchObject(worker)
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
  act(() => changed(null))
  expect(result.current).toBe('bot-hidden')
})

describe('saving', () => {
  it('keeps unreadable data aside, and publishes nothing when a save fails', () => {
    localStorage.setItem(KEY, '{"keys":7}')
    toggleBotPin('local/a', 'a', true)
    expect(localStorage.getItem(`${KEY}.invalid`)).toBe('{"keys":7}')
    expect(readPins()).toEqual({ keys: ['local/a'], folded: false })

    const { result } = renderHook(() => useSidebarList([bot('a', 0), bot('b', 1)]))
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => (key === KEY ? '{"keys":["local/a"]}' : null),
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
  const away = bot('far', 1, {}, 'runtime:away')
  const asker = bot('ada', 2, { chatSessionId: 'ada' })
  const entries = [CREW, away, asker]
  const hosts = (state: 'live' | 'offline'): void => {
    const listed = { hostId: 'local' as const, state: 'live' as const }
    setBotHostListing({ hosts: [listed, { hostId: 'runtime:away', state }], updateNeeded: [] })
  }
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
  act(() => changed(BOT_FOLDER_KEY))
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

it('opens only what hides a revealed row, and nothing once the reveal or the folder is out of date', async () => {
  const now = (): boolean => true
  putFolders([folder('G', 'k'), folder('F', 'Pm', true)])
  putPins(['folder:G'], true)
  // An ordinary folder opens by itself.
  expect(unfoldBotFolder('local/m', now)).toBe(true)
  await act(async () => {})
  expect(foldedFolders()).toEqual([false, false])
  expect(readPins()).toMatchObject({ folded: true })
  // A pinned folder that is open still needs Pinned open.
  expect(unfoldBotFolder('local/k', () => false)).toBe(false)
  expect(readPins()).toMatchObject({ folded: true })
  expect(unfoldBotFolder('local/k', now)).toBe(true)
  expect(readPins()).toMatchObject({ folded: false })
  expect(unfoldBotFolder('local/k', now)).toBe(false)

  putFolders([folder('G', 'k', true), folder('F', 'Pm', true)])
  let current = true
  atLock = () => (current = false)
  unfoldBotFolder('local/k', () => current)
  await act(async () => {})
  expect(foldedFolders()).toEqual([true, true])
  // The row was filed elsewhere before the save: neither folder opens.
  atLock = () => putFolders([folder('G', '', true), folder('F', 'Pmk', true)])
  unfoldBotFolder('local/k', now)
  await act(async () => {})
  expect(foldedFolders()).toEqual([true, true])
})
const readFolders = () => readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
const foldedFolders = (): boolean[] => readFolders().folders.map(({ folded }) => folded)

type ProviderProps = Pick<
  React.ComponentProps<typeof BotFolderProvider>,
  'list' | 'listRef' | 'children'
> & { entries: Entry[] }
/** The section's own provider, which hands rows their pins and folders. */
function Provider({ entries, ...props }: ProviderProps) {
  const scope = { entries: props.list.entries, activeWorkspaceId: null, activeGroupId: null }
  const { selectionForEntry } = useBotSidebarSelection(scope)
  const own = { savedEntries: entries, selectionForEntry, endForReveal: () => {} }
  return <BotFolderProvider enabled order={[]} {...own} {...props} />
}

describe('Alt with an arrow', () => {
  const entries = [CREW, bot('P', 0), bot('Q', 1), bot('k', 2), bot('last', 3)]
  const KEYS = ['local/crew', 'local/P', 'local/Q', 'folder:G', 'local/last']
  const nothing = (): void => {}

  /** The real rows. P has a worker under it, and Q's name can't be edited. */
  function Rows() {
    const listRef = useRef<HTMLDivElement>(null)
    const list = useSidebarList(entries)
    const row = (id: string, actionsDisabled = false) => (
      <BotSidebarRow
        key={id}
        entryKey={`local/${id}`}
        avatar={null}
        name={id}
        workspaceId={`folder:home-${id}`}
        hostId="local"
        status={null}
        isUnread={false}
        isActive={false}
        actionsDisabled={actionsDisabled}
        onOpen={nothing}
        onRename={async () => {}}
        age={null}
        line={<button>{`${id} waits`}</button>}
        fold={{ open: true, name: id, onToggle: nothing }}
        hoverDetails={() => null}
        menuItems={null}
        menuFooter={null}
      />
    )
    const framed = (id: string, children: React.ReactNode) => (
      <BotSidebarDragFrame id={`local/${id}`} dragIndex={undefined}>
        {children}
      </BotSidebarDragFrame>
    )
    const pinnedFolder = list.rows.find((each) => each.kind === 'folder')
    return (
      <Provider list={list} entries={entries} listRef={listRef}>
        {framed(
          'crew',
          <BotGroupRow
            group={CREW.group}
            home={CREW.home}
            members={[]}
            isActive={false}
            onOpen={nothing}
            onManageMembers={nothing}
            onDelete={nothing}
          />
        )}
        {framed('P', [
          row('P'),
          <div key="worker" data-worktree-card-surface="true">
            <WorktreeTitleInlineRename displayName="worker" onRename={async () => {}} />
          </div>
        ])}
        {framed('Q', row('Q', true))}
        {pinnedFolder && (
          <BotFolderRow
            row={pinnedFolder}
            permissions={list.permissions}
            onReview={nothing}
            dragging={false}
            filtered={false}
          />
        )}
      </Provider>
    )
  }
  beforeEach(() => {
    publishBots([makeTestBot({ id: 'k', name: 'k' })], answer({ k: 1 }))
    putFolders([folder('G', 'k', true)], [])
    putPins(KEYS)
    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <Rows />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
  })
  const title = (name: string): HTMLElement =>
    screen.getByText(name, { selector: '[data-worktree-title-inline-rename]' })
  /** Whether the key was taken, and the pins after it. */
  const press = (on: Element, keys: object = {}) => {
    const taken = !fireEvent.keyDown(on, { key: 'ArrowDown', altKey: true, ...keys })
    const moved = JSON.stringify(readPins()) !== JSON.stringify({ keys: KEYS, folded: false })
    return { taken, moved }
  }
  const IGNORED = { taken: false, moved: false }

  it.each([
    ['a bot', () => title('P'), 'crew Q P G last'],
    ['a group chat', () => title('crew'), 'P crew Q G last'],
    ['a bot that can’t be renamed', () => title('Q').closest('[tabindex="0"]')!, 'crew P G Q last'],
    ['a folder', () => screen.getByRole('button', { name: 'G' }), 'crew P Q last G']
  ])('moves %s from its own name', (_kind, stop, order) => {
    expect(press(stop())).toEqual({ taken: true, moved: true })
    expect(readPins()).toMatchObject({
      keys: order.split(' ').map((id) => (id === 'G' ? 'folder:G' : `local/${id}`))
    })
  })

  it('leaves every other control and key alone', async () => {
    const own = title('P')
    expect(press(own, { altKey: false })).toEqual(IGNORED)
    expect(press(own, { key: 'ArrowLeft' })).toEqual(IGNORED)
    for (const other of ['ctrlKey', 'metaKey', 'shiftKey']) {
      expect(press(own, { [other]: true })).toEqual(IGNORED)
    }
    expect(press(title('worker'))).toEqual(IGNORED)
    for (const name of ['P waits', 'Q waits', '1 needs you']) {
      expect(press(screen.getByRole('button', { name }))).toEqual(IGNORED)
    }
    // Nor does a worker's name stand in for the bot's while that is edited.
    fireEvent.doubleClick(own)
    expect(press(await screen.findByRole('textbox')).moved).toBe(false)
    expect(press(title('worker'))).toEqual(IGNORED)
    // The options button opens on an arrow by itself.
    const options = screen.getByRole('button', { name: 'Options for G' })
    expect(press(options).moved).toBe(false)
    expect(press(screen.getByRole('menuitem', { name: 'Unpin' })).moved).toBe(false)
  })
})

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
  return (
    <Provider list={list} entries={entries} listRef={listRef}>
      <BotSidebarDragContext.Provider value={drag}>
        <div ref={listRef} data-list="" data-bot-sidebar-list="">
          <BotSidebarVirtualRows
            entries={list.rows}
            gapBefore={list.topCount}
            draggingId={drag.state.draggingGroupId}
            drag={drag.listDrag}
            revealId={undefined}
            renderEntry={({ id }, index) =>
              id.startsWith('folder:') ? (
                <div data-bot-folder={id.slice(7)} data-place="">
                  <div
                    data-bot-folder-header=""
                    data-project-group-header-drag-handle=""
                    onPointerDown={(event) => drag.onHandlePointerDown(event, id)}
                  />
                </div>
              ) : (
                <div data-bot-parent-folder={list.folderOf(id)?.id}>
                  <BotSidebarDragFrame id={id} dragIndex={index - list.topCount}>
                    <div data-place="" data-project-group-header-drag-handle="" />
                  </BotSidebarDragFrame>
                </div>
              )
            }
          />
        </div>
      </BotSidebarDragContext.Provider>
    </Provider>
  )
}
const clearSelection = vi.fn()

describe('dropping', () => {
  const rowEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-bot-row]')]
  const frames: FrameRequestCallback[] = []
  // As the browser lays them out: the first row after Pinned has a gap above its content.
  const gapOf = (row: HTMLElement): number =>
    row.classList.contains('pt-3') ? 12 : Number.parseFloat(row.style.paddingTop) || 0
  const topOf = (row: HTMLElement): number => {
    const above = rowEls().slice(0, rowEls().indexOf(row))
    return above.reduce((top, each) => top + gapOf(each) + ROW, 0)
  }
  const contentOf = (row: HTMLElement): number => topOf(row) + gapOf(row)
  const LIST = ENTRIES.length * ROW * 2
  let scrolled = 0
  beforeEach(() => {
    scrolled = 0
    clearSelection.mockClear()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const row = this.closest<HTMLElement>('[data-bot-row]')
      if (!row) {
        return new DOMRect(0, 'botRows' in this.dataset ? -scrolled : 0, 200, LIST)
      }
      return row === this
        ? new DOMRect(0, topOf(row) - scrolled, 200, gapOf(row) + ROW)
        : new DOMRect(0, contentOf(row) - scrolled, 200, ROW)
    })
    const size = (name: 'offsetTop' | 'offsetHeight' | 'scrollHeight', of: typeof topOf) =>
      vi.spyOn(HTMLElement.prototype, name, 'get').mockImplementation(function (this: HTMLElement) {
        return of(this)
      })
    size('offsetTop', topOf)
    size('offsetHeight', (el) =>
      'botRow' in el.dataset ? gapOf(el) + ROW : el.closest('[data-bot-row]') ? ROW : LIST
    )
    size('scrollHeight', () => LIST)
    // Run once per move: autoscroll re-arms every frame, so act() would never go idle.
    frames.length = 0
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
    vi.stubGlobal('api', { ui: { set: async () => {} } })
    vi.spyOn(document, 'elementFromPoint').mockImplementation((_x, y) => {
      const at = y + scrolled
      const row = rowEls().find((each) => at >= topOf(each) && at < contentOf(each) + ROW)
      return (row && at >= contentOf(row) ? row.querySelector('[data-place]') : row) ?? null
    })
    putFolders(FOLDERS)
    putPins(['local/P', 'folder:G'])
  })

  /** Each row's inline style, by row. */
  const styles = (): Record<string, string> =>
    Object.fromEntries(rowEls().map((row) => [row.dataset.botRow!, row.style.cssText]))
  let during = {}
  let after = {}
  let cue = ''
  /** What the list shows for the place under the pointer. */
  function readCue(): string {
    const marked = document.querySelector<HTMLElement>('[data-bot-folder-drop]')
    const row = marked?.closest<HTMLElement>('[data-bot-row]')?.dataset.botRow
    return marked
      ? `${marked.dataset.botFolderDrop} ${row}`
      : document.querySelector('[data-bot-rows] > [role=presentation]')
        ? 'line'
        : 'none'
  }
  /** Runs before the row is let go; `show` lists other entries. */
  type Mid = (show: (entries: Entry[]) => void) => void
  /** Shown: P, G, k, F, m, U, V, W. `part` is how far down the row's content the pointer is. */
  async function drop(grabbed: string, selected: string, over: string, part: number, mid?: Mid) {
    const view = render(<List entries={ENTRIES} selected={selected} />)
    const idOf = (name: string): string =>
      /^[GF]$/.test(name) ? `folder:${name}` : `local/${name}`
    const rowOf = (name: string): HTMLElement =>
      rowEls().find((row) => row.dataset.botRow === idOf(name))!
    const pointer = { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 5 }
    const from = contentOf(rowOf(grabbed)) - scrolled + ROW / 2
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
    const to = contentOf(rowOf(over)) - scrolled + part * ROW
    await move(to)
    cue = readCue()
    during = styles()
    const show = (left: Entry[]) => view.rerender(<List entries={left} selected={selected} />)
    await act(async () => mid?.(show))
    await act(async () => {
      fireEvent.pointerUp(window, { ...pointer, buttons: 0, clientY: to })
    })
    after = styles()
    view.unmount()
    return saved()
  }
  const short = (keys: readonly string[]): string =>
    keys.map((key) => key.replace(/^(local\/|folder:)/, '')).join('')
  const names = (keys: readonly string[]): string => short(keys.filter((key) => !isFolderKey(key)))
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

  /** Folders and loose rows as the list keeps them. */
  const root = (): string => short(rootOrder(readFolders(), []))

  // F is the first row after Pinned, so a gap sits above it that belongs to no row.
  it.each([
    { part: 0.1, order: 'WFGUV', members: 'm Pk', shows: 'line' },
    { part: 0.6, order: 'FGUV', members: 'mPW k', shows: 'inside folder:F' },
    { part: 0.9, order: 'FWGUV', members: 'm Pk', shows: 'line' },
    { part: -0.15, order: 'FGUVW', members: 'm Pk', shows: 'none' }
  ])('drops by what is seen of the first folder after Pinned, at $part', async (place) => {
    for (const grab of ['P', 'W']) {
      for (const [sortBy, folded, scroll] of [
        ['manual', false, 0],
        ['recent', false, 30],
        ['manual', true, 30],
        ['recent', true, 0]
      ] as const) {
        putFolders([folder('F', 'm', folded), folder('G', 'Pk')])
        setView({ sortBy })
        clearSelection.mockClear()
        scrolled = scroll
        const loose = place.order.replace(/[FG]/g, '')
        expect(await drop(grab, 'PW', 'F', place.part)).toBe(`${place.members} ${loose}`)
        expect(root()).toBe(place.order)
        expect(cue).toBe(place.shows)
        expect(sort()).toBe(place.shows === 'line' ? 'manual' : sortBy)
        expect(clearSelection).toHaveBeenCalledTimes(place.shows === 'none' ? 0 : 1)
        expect(readPins()).toEqual({ keys: ['local/P', 'folder:G'], folded: false })
      }
    }
  })

  it('a pin has no place over the other members of its own pinned folder', async () => {
    const both = ['local/P', 'folder:F']
    for (const keys of [both, both.toReversed()]) {
      putPins(keys)
      for (const part of [0.1, 0.5, 0.9]) {
        expect(await drop('P', '', 'm', part)).toBe(SAME)
        expect(cue).toBe('none')
        expect(readPins()).toMatchObject({ keys })
      }
    }
    // The folder's own row and another pinned folder's member are still places.
    await drop('P', '', 'F', 0.1)
    expect(cue).toBe('before folder:F')
    expect(readPins()).toMatchObject({ keys: ['local/P', 'folder:F'] })
    putPins(['local/P', 'folder:F', 'folder:G'])
    await drop('P', '', 'k', 0.5)
    expect(readPins()).toMatchObject({ keys: ['folder:F', 'folder:G', 'local/P'] })
    expect(saved()).toBe(SAME)
  })

  it('goes by the folder a pin is filed in when it is let go', async () => {
    const loose = ['local/V', 'local/W']
    putPins(['local/U', 'folder:G'])
    // Filed nowhere, U passes a pinned folder's member and has no place over any other.
    await drop('U', '', 'm', 0.5)
    expect(readPins()).toMatchObject({ keys: ['local/U', 'folder:G'] })
    await drop('U', '', 'k', 0.5, () => putFolders([folder('G', 'kU'), folder('F', 'Pm')], loose))
    expect(cue).toBe('after local/k')
    expect(readPins()).toMatchObject({ keys: ['local/U', 'folder:G'] })
    await drop('U', '', 'k', 0.5, () => putFolders(FOLDERS))
    expect(cue).toBe('none')
    expect(readPins()).toMatchObject({ keys: ['folder:G', 'local/U'] })
  })

  it('with no pins, a folder passes another one whole and rows carry no style', async () => {
    putPins([])
    const view = render(<List entries={ENTRIES} selected="" />)
    expect(rowEls().filter((row) => row.hasAttribute('style'))).toEqual([])
    view.unmount()
    expect(await drop('F', '', 'k', 0.5)).toBe('Pm k UVW')
    expect(cue).toBe('before folder:G')
  })

  it('a row under the gap slides with it, and gives up both when the drop is done', async () => {
    putFolders([folder('F', 'm'), folder('G', 'Pk')])
    await drop('W', 'PW', 'F', 0.1)
    expect(during).toMatchObject({
      'folder:F': 'padding-top: 12px; transform: translateY(40px);',
      'local/m': 'transform: translateY(40px);',
      'folder:G': ''
    })
    expect(after).toMatchObject({ 'local/W': 'padding-top: 12px;', 'folder:F': '', 'local/m': '' })
  })

  it('pins alone have no place beside a row, but can be filed', async () => {
    putPins(['local/P', 'local/V', 'folder:G'])
    expect(await drop('P', 'PV', 'W', 0.9)).toBe(SAME)
    expect(await drop('P', 'PV', 'F', 0.5)).toBe('k PmV UW')
  })

  it('when the target leaves mid-drag, only an unpinned row falls back beside its neighbor', async () => {
    const leave: Mid = (show) => show(ENTRIES.slice(0, -1))
    expect(await drop('P', 'PU', 'W', 0.1, leave)).toBe(SAME)
    expect(await drop('U', 'PU', 'W', 0.1, leave)).toBe('k Pm VUW')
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
    for (const [over, part] of Object.entries({ m: 0.5, F: 0.05, W: 0.9 })) {
      expect(await drop('P', '', over, part)).toBe(SAME)
    }
    expect(readPins()).toMatchObject({ keys: ['local/P', 'folder:G'] })
    expect(await drop('P', '', 'G', 0.5)).toBe('kP m UVW')
    expect(await drop('U', '', 'P', 0.9)).toBe('kP m UVW')
    expect(await drop('U', '', 'G', 0.05)).toBe('kPU m VW')
  })

  it.each([
    { pins: [], folded: false, order: 'PkmVWU' },
    { pins: ['local/V'], folded: false, order: 'PkmWVU' },
    { pins: ['local/V'], folded: true, order: 'PkmWVU' }
  ])(
    'without folders, a loose row moves and $pins keeps its saved place (folded: $folded)',
    async ({ pins, folded, order: expected }) => {
      localStorage.removeItem(BOT_FOLDER_KEY)
      changed(BOT_FOLDER_KEY)
      putPins(pins, folded)
      mocks.bots = ENTRIES.map((entry) => entry.bot)
      publishBots(mocks.bots)
      await drop('U', '', 'W', 0.9)
      const updates = () => mocks.calls.filter(({ method }) => method === 'bots.update')
      await vi.waitFor(() => expect(updates()).not.toHaveLength(0))
      const orders = new Map(ENTRIES.map((_, at) => [[...'PkmUVW'][at]!, at]))
      for (const { params } of updates()) {
        orders.set(params.botId, params.updates.sidebarOrder)
      }
      const order = [...orders].sort((a, b) => a[1] - b[1]).map(([id]) => id)
      expect(order.join('')).toBe(expected)
      expect(readPins()).toEqual({ keys: pins, folded })
    }
  )
})
