// @vitest-environment happy-dom

import { act, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '../sidebar/worktree-list/drag/project-group-header-drop'
import type { FolderLayout } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { useBotSidebarReorder } from './use-bot-sidebar-reorder'

type BotEntry = Extract<BotSidebarSelectionEntry, { kind: 'bot' }>

function makeEntry(id: string, name: string, order: number): BotEntry {
  const folderId = `fw-${id}`
  const bot: Bot = {
    id,
    name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: id,
    folderWorkspaceId: folderId,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    sidebarOrder: order,
    createdAt: 1,
    updatedAt: 1
  }
  const home: BotEntry['home'] = {
    id: folderId,
    projectGroupId: 'pg-bots',
    name,
    folderPath: `/tmp/${id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: order,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
  return { id: `local/${id}`, kind: 'bot', bot, home }
}

const ENTRIES: readonly BotEntry[] = [
  makeEntry('bot-1', 'Alpha', 0),
  makeEntry('bot-2', 'Beta', 1),
  makeEntry('bot-3', 'Gamma', 2)
]

function Harness({
  selectedEntries,
  clearSelection
}: {
  selectedEntries: readonly BotSidebarSelectionEntry[]
  clearSelection: () => void
}) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const reorder = useBotSidebarReorder(ENTRIES, listRef, true, true, () => {}, undefined, {
    selectedEntries,
    clearSelection
  })
  return (
    <div ref={listRef} data-testid="bot-list">
      {ENTRIES.map((entry, index) =>
        reorder.listDrag?.lifted.has(entry.id) &&
        entry.id !== reorder.state.draggingGroupId ? null : (
          <div
            key={entry.id}
            data-testid={`row-${entry.bot.id}`}
            data-project-group-header-drag-handle="true"
            data-project-group-header-bucket={ROOT_PROJECT_GROUP_HEADER_BUCKET}
            data-project-group-header-id={entry.id}
            data-project-group-header-index={index}
            onPointerDown={(event) => reorder.onHandlePointerDown(event, entry.id)}
          >
            {entry.bot.name}
          </div>
        )
      )}
    </div>
  )
}

// Folder f holds Alpha; Beta and Gamma are loose. Rows are 60px and close up as others leave.
const FOLDER_LAYOUT: FolderLayout = {
  folders: [{ id: 'f', name: 'f', icon: 'Box', folded: false, keys: [ENTRIES[0].id] }],
  loose: ['folder:f', ENTRIES[1].id, ENTRIES[2].id, 'local/bot-4']
}
const FOLDER_ENTRIES = [...ENTRIES, makeEntry('bot-4', 'Delta', 3)]
const FOLDER_ROWS = [{ id: 'folder:f' }, ...FOLDER_ENTRIES]

function FolderHarness({ selected }: { selected: number[] }) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const reorder = useBotSidebarReorder(FOLDER_ENTRIES, listRef, true, true, () => {}, {
    layout: FOLDER_LAYOUT,
    rows: FOLDER_ROWS,
    order: FOLDER_ENTRIES.map(({ id }) => id),
    visibleEntries: FOLDER_ENTRIES,
    selectedEntries: selected.map((index) => FOLDER_ENTRIES[index]!),
    clearSelection: () => {}
  })
  const { slot, grabbedStays, lifted } = reorder.listDrag ?? {}
  return (
    <>
      <div data-testid="header" data-sidebar-section-header="bots" />
      <div ref={listRef} data-testid="bot-list">
        <output>
          {JSON.stringify({ slot, grabbedStays, lifted: [...(lifted?.keys() ?? [])] })}
        </output>
        <div data-bot-rows="">
          {FOLDER_ROWS.filter(({ id }) => !reorder.listDrag?.lifted.has(id)).map(({ id }) => (
            <div
              key={id}
              data-testid={id}
              data-bot-row={id}
              data-project-group-header-drag-handle="true"
              onPointerDown={(event) => reorder.onHandlePointerDown(event, id)}
            />
          ))}
        </div>
      </div>
    </>
  )
}

function setRect(
  el: HTMLElement,
  rect: { left: number; top: number; width: number; height: number }
) {
  el.getBoundingClientRect = () => ({
    ...rect,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({})
  })
}

describe('dragging several bots with folders', () => {
  beforeEach(() => {
    const at = (el: HTMLElement) => [...(el.parentElement?.children ?? [])].indexOf(el)
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return at(this) * 60
    })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  async function drag(selected: number[], grabbed: number, over: string, ...path: number[]) {
    const view = render(<FolderHarness selected={selected} />)
    document.elementFromPoint = () => view.getByTestId(over)
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame))
    const pointer = { bubbles: true, buttons: 1, pointerId: 5, pointerType: 'mouse', clientX: 100 }
    const row = view.getByTestId(FOLDER_ENTRIES[grabbed]!.id)
    await act(async () => {
      row.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, clientY: 150 }))
    })
    // One move is enough: it both starts the drag and shows where it lands.
    for (const clientY of path) {
      await act(async () => {
        window.dispatchEvent(new PointerEvent('pointermove', { ...pointer, clientY }))
      })
    }
    await act(async () => frames.splice(0).forEach((frame) => frame(16)))
    const result: unknown = JSON.parse(view.getByRole('status').textContent ?? '')
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    view.unmount()
    return result
  }

  it('shows the landing slot from the move that starts the drag', async () => {
    // Beta and Gamma, by Beta: folder, Alpha, Beta, Delta stay. 200 is Delta's upper half.
    expect(await drag([1, 2], 1, 'local/bot-4', 200)).toMatchObject({ slot: 4 })
  })

  it('puts every row back where the drag began, though another row moved under it', async () => {
    const nothing = { slot: null, lifted: [] }
    expect(await drag([1, 2], 1, 'local/bot-4', 200, 150)).toMatchObject(nothing)
    expect(await drag([1, 2], 1, 'local/bot-4', 200, 165)).not.toMatchObject(nothing)
  })

  it('holds the row where it was grabbed, though the list moved it as the drag began', async () => {
    const view = render(<FolderHarness selected={[1, 2]} />)
    const row = view.getByTestId('local/bot-2')
    const pointer = { bubbles: true, buttons: 1, pointerId: 5, pointerType: 'mouse', clientX: 100 }
    setRect(row, { left: 0, top: 120, width: 240, height: 60 })
    await act(async () => {
      row.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, clientY: 150 }))
    })
    setRect(row, { left: 0, top: 0, width: 240, height: 60 })
    await act(async () => {
      window.dispatchEvent(new PointerEvent('pointermove', { ...pointer, clientY: 200 }))
    })
    const picture = document.querySelector<HTMLElement>('[data-worktree-sidebar-drag-preview]')
    expect(picture?.style.transform).toContain('translate3d(0px, 170px, 0)')
    view.unmount()
  })

  it('leaves the grabbed bot in the list when only the others move', async () => {
    // Leaving the folder moves Alpha; Beta is loose already.
    expect(await drag([0, 1], 1, 'header', 40)).toMatchObject({
      grabbedStays: true,
      lifted: ['local/bot-1']
    })
  })
})

describe('dragging a folder out of the window', () => {
  const group: BotSidebarSelectionEntry = {
    id: 'local/room',
    kind: 'group',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a drag reads only these group fields
    group: { id: 'room', name: 'Room', hostId: LOCAL_EXECUTION_HOST_ID } as Extract<
      BotSidebarSelectionEntry,
      { kind: 'group' }
    >['group'],
    home: { ...ENTRIES[0]!.home, id: 'fw-room' }
  }

  function FolderOnly({ layout }: { layout: FolderLayout }) {
    const listRef = useRef<HTMLDivElement | null>(null)
    const all = [...ENTRIES, group]
    const foldedKeys = new Set(
      layout.folders.filter(({ folded }) => folded).flatMap(({ keys }) => keys)
    )
    const entries = all.filter(({ id }) => !foldedKeys.has(id))
    const reorder = useBotSidebarReorder(entries, listRef, true, true, () => {}, {
      layout,
      rows: [{ id: 'folder:f' }, ...entries],
      order: all.map(({ id }) => id),
      visibleEntries: all,
      selectedEntries: [],
      clearSelection: () => {}
    })
    return (
      <div ref={listRef}>
        <div
          data-testid="folder"
          data-project-group-header-drag-handle=""
          onPointerDown={(event) => reorder.onHandlePointerDown(event, 'folder:f')}
        />
      </div>
    )
  }

  afterEach(() => {
    setBotHostListing({ hosts: [], updateNeeded: [] })
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
    localStorage.removeItem(BOT_FOLDER_KEY)
    vi.unstubAllGlobals()
  })

  it.each([
    { name: 'open', keys: ['local/bot-1', 'local/room'], moved: ['bot-1', 'room'] },
    { name: 'folded', folded: true, keys: ['local/bot-1', 'local/room'], moved: ['bot-1', 'room'] },
    { name: 'empty', keys: [], moved: null },
    {
      name: 'one in another window',
      keys: ['local/bot-1', 'local/bot-2', 'local/room'],
      elsewhere: ['fw-bot-1'],
      moved: ['bot-2', 'room']
    },
    {
      name: 'all in another window',
      keys: ['local/bot-1', 'local/room'],
      elsewhere: ['fw-bot-1', 'fw-room'],
      moved: null
    },
    {
      name: 'a child, direct member and window owner change after release',
      keys: ['folder:child', 'local/bot-2', 'local/bot-3', 'local/room'],
      changeAfterRelease: true,
      moved: ['room']
    }
  ])('moves what a folder still has here: $name', async (scenario) => {
    const { folded = false, keys, elsewhere = [], changeAfterRelease, moved } = scenario
    const claims: unknown[] = []
    const highlights: unknown[] = []
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    const ownerByWorkspace = Object.fromEntries(
      elsewhere.map((id) => [
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey(id)),
        'win-2'
      ])
    )
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace }, { hydrated: true })
    const frames: (() => void)[] = []
    const dropTarget = Promise.withResolvers<string | null>()
    if (!changeAfterRelease) {
      dropTarget.resolve(null)
    }
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run))
    vi.stubGlobal('api', {
      ownership: {
        windowKey: MAIN_WINDOW_KEY,
        windowKind: 'main',
        dropTarget: () => dropTarget.promise,
        updateDropHighlight: (request: unknown) => highlights.push(request)
      },
      runtime: {
        call: async (request: { method: string; params: unknown }) => {
          claims.push(request)
          return { ok: true, result: { ok: false, code: 'unavailable' } }
        }
      }
    })
    const root = { id: 'f', name: 'Release', icon: 'Box', folded, keys }
    const child = { id: 'child', name: 'API', icon: 'Box', folded: false, keys: ['local/bot-1'] }
    const layout = { folders: changeAfterRelease ? [root, child] : [root], loose: [] }
    let saved = JSON.stringify(layout)
    localStorage.setItem(BOT_FOLDER_KEY, saved)
    document.elementFromPoint = () => null
    const view = render(<FolderOnly layout={layout} />)
    const send = (target: EventTarget, type: string, x: number) =>
      act(async () => {
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            buttons: type === 'pointerup' ? 0 : 1,
            pointerId: 6,
            pointerType: 'mouse',
            clientX: x,
            clientY: 100,
            screenX: x,
            screenY: 100
          })
        )
      })
    await send(view.getByTestId('folder'), 'pointerdown', 100)
    await send(window, 'pointermove', -300)
    await act(async () => frames.splice(0).forEach((run) => run()))
    await send(window, 'pointerup', -300)
    if (changeAfterRelease) {
      saved = JSON.stringify({
        ...layout,
        folders: [{ ...root, keys: ['local/bot-3', 'local/room'] }, child]
      })
      localStorage.setItem(BOT_FOLDER_KEY, saved)
      setWindowOwnershipSnapshot(
        {
          claims: [],
          ownerByWorkspace: { [workspaceIdentityOf('local', 'folder:fw-bot-3')]: 'win-2' }
        },
        { hydrated: true }
      )
      await act(async () => dropTarget.resolve(null))
    }
    view.unmount()

    const label = { kind: 'name', name: 'Release' }
    // With nothing to move main still hears of it, so the copy can say so.
    expect(highlights[0]).toMatchObject(moved ? { label } : { items: [] })
    expect(claims).toMatchObject(
      moved
        ? [
            {
              method: 'window.claim',
              params: {
                target: 'new-window',
                ...(moved.length === 1
                  ? { item: { kind: 'bot', botId: moved[0] } }
                  : { items: moved.map((botId) => ({ kind: 'bot', botId })) })
              }
            }
          ]
        : []
    )
    expect(localStorage.getItem(BOT_FOLDER_KEY)).toBe(saved)
  })
})

describe('useBotSidebarReorder without folders (folders off / secondary bot window)', () => {
  let unmount: (() => void) | null = null
  const rpcCalls: { method: string; params: unknown }[] = []

  beforeEach(() => {
    rpcCalls.length = 0
    vi.stubGlobal('innerWidth', 1200)
    vi.stubGlobal('innerHeight', 800)
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
    vi.stubGlobal('api', {
      ...window.api,
      ownership: {
        windowKey: MAIN_WINDOW_KEY,
        windowKind: 'main',
        dropTarget: vi.fn(async () => null)
      },
      runtime: {
        call: vi.fn(async (req: { method: string; params: unknown }) => {
          rpcCalls.push(req)
          if (req.method === 'bots.list') {
            return { ok: true, result: { bots: ENTRIES.map(({ bot }) => bot), botsEnabled: true } }
          }
          if (req.method === 'bots.groups.list') {
            return { ok: true, result: { groups: [] } }
          }
          return { ok: true, result: { ok: true, bot: ENTRIES[0].bot } }
        })
      }
    })
  })

  afterEach(() => {
    unmount?.()
    unmount = null
    for (const el of document.querySelectorAll('[data-worktree-sidebar-drag-preview]')) {
      el.remove()
    }
    setBotHostListing({ hosts: [], updateNeeded: [] })
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function mountList(clearSelection = vi.fn()) {
    const view = render(
      <Harness selectedEntries={[ENTRIES[0], ENTRIES[1]]} clearSelection={clearSelection} />
    )
    unmount = view.unmount
    const list = view.getByTestId('bot-list')
    setRect(list, { left: 0, top: 0, width: 260, height: 600 })
    Object.defineProperty(list, 'scrollHeight', { value: 600, configurable: true })
    Object.defineProperty(list, 'clientHeight', { value: 600, configurable: true })
    ENTRIES.forEach((entry, index) => {
      const row = view.getByTestId(`row-${entry.bot.id}`)
      setRect(row, { left: 10, top: index * 60, width: 240, height: 50 })
    })
    return { view, clearSelection }
  }

  it('keeps the count badge hidden anywhere inside the window (even right of the sidebar) and reorders only the grabbed row', async () => {
    const { view } = mountList()
    const row0 = view.getByTestId('row-bot-1')

    await act(async () => {
      row0.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 1,
          pointerId: 1,
          pointerType: 'mouse',
          clientX: 100,
          clientY: 25
        })
      )
    })

    // Move right of the 260px sidebar list, still inside the 1200x800 viewport, below Gamma.
    await act(async () => {
      window.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 1,
          pointerId: 1,
          pointerType: 'mouse',
          clientX: 400,
          clientY: 170
        })
      )
    })

    const badge = document.querySelector<HTMLElement>('[data-worktree-sidebar-drag-count]')
    expect(badge).not.toBeNull()
    expect(badge?.style.display).toBe('none')

    // Releasing inside the window commits a local single-row reorder (only Alpha moves past Gamma).
    await act(async () => {
      window.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 0,
          pointerId: 1,
          pointerType: 'mouse',
          clientX: 400,
          clientY: 170
        })
      )
    })

    const updates = rpcCalls
      .filter((call) => call.method === 'bots.update')
      .map((call) => call.params)
    // Order shifts from [bot-1(0), bot-2(1), bot-3(2)] to [bot-2(0), bot-3(1), bot-1(2)] (only bot-1 moved).
    expect(updates).toEqual([
      { botId: 'bot-2', updates: { sidebarOrder: 0 } },
      { botId: 'bot-3', updates: { sidebarOrder: 1 } },
      { botId: 'bot-1', updates: { sidebarOrder: 2 } }
    ])
    expect(rpcCalls.some((call) => call.method === 'window.claim')).toBe(false)
  })

  it('shows the count badge only once the pointer leaves the window viewport and moves all selected bots on outside drop', async () => {
    const clearSelection = vi.fn()
    const { view } = mountList(clearSelection)
    const row0 = view.getByTestId('row-bot-1')

    await act(async () => {
      row0.dispatchEvent(
        new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 1,
          pointerId: 2,
          pointerType: 'mouse',
          clientX: 100,
          clientY: 25
        })
      )
    })

    // Promote drag inside the window (both in the list and over the content pane): badge stays hidden.
    await act(async () => {
      window.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 1,
          pointerId: 2,
          pointerType: 'mouse',
          clientX: 400,
          clientY: 40
        })
      )
    })
    const badge = document.querySelector<HTMLElement>('[data-worktree-sidebar-drag-count]')
    expect(badge?.style.display).toBe('none')

    // Move outside the 1200x800 window viewport: badge becomes visible with count 2.
    await act(async () => {
      window.dispatchEvent(
        new PointerEvent('pointermove', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 1,
          pointerId: 2,
          pointerType: 'mouse',
          clientX: 1250,
          clientY: 120
        })
      )
    })
    expect(badge?.textContent).toBe('2')
    expect(badge?.style.display).toBe('')

    // Drop past the window detach margin: all selected bots are claimed into a new window.
    await act(async () => {
      window.dispatchEvent(
        new PointerEvent('pointerup', {
          bubbles: true,
          cancelable: true,
          button: 0,
          buttons: 0,
          pointerId: 2,
          pointerType: 'mouse',
          clientX: 1300,
          clientY: 120,
          screenX: 1300,
          screenY: 120
        })
      )
    })

    await vi.waitFor(() => {
      expect(rpcCalls.some((call) => call.method === 'window.claim')).toBe(true)
    })
    const claimCall = rpcCalls.find((call) => call.method === 'window.claim')
    expect(claimCall?.params).toMatchObject({
      target: 'new-window',
      items: [
        {
          kind: 'bot',
          hostId: LOCAL_EXECUTION_HOST_ID,
          homeWorkspaceKey: folderWorkspaceKey('fw-bot-1'),
          botId: 'bot-1'
        },
        {
          kind: 'bot',
          hostId: LOCAL_EXECUTION_HOST_ID,
          homeWorkspaceKey: folderWorkspaceKey('fw-bot-2'),
          botId: 'bot-2'
        }
      ]
    })
    expect(clearSelection).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the list shows the move', true],
    ['main refuses', false]
  ])('keeps dropped bots out of the list until %s', async (_name, ok) => {
    const answer = Promise.withResolvers<unknown>()
    const { call } = window.api.runtime
    vi.spyOn(window.api.runtime, 'call').mockImplementation((req) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the claim reply is only passed through.
      req.method === 'window.claim' ? (answer.promise as ReturnType<typeof call>) : call(req)
    )
    const { view } = mountList()
    const send = (target: EventTarget, type: string, clientX: number) =>
      act(async () => {
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            buttons: type === 'pointerup' ? 0 : 1,
            pointerId: 4,
            pointerType: 'mouse',
            clientX,
            clientY: 100
          })
        )
      })
    await send(view.getByTestId('row-bot-1'), 'pointerdown', 100)
    await send(window, 'pointermove', 1300)
    await send(window, 'pointerup', 1300)
    expect(view.queryByTestId('row-bot-2')).toBeNull()

    await act(async () =>
      answer.resolve({
        ok: true,
        result: ok ? { ok, windowKey: 'win-2' } : { ok, code: 'unavailable' }
      })
    )
    if (ok) {
      const identity = (id: string) =>
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, folderWorkspaceKey(id))
      // Main's reply can come before the ownership update.
      expect(view.queryByTestId('row-bot-2')).toBeNull()
      await act(async () =>
        setWindowOwnershipSnapshot(
          {
            claims: [],
            ownerByWorkspace: {
              [identity('fw-bot-1')]: 'win-2',
              [identity('fw-bot-2')]: 'win-2'
            }
          },
          { hydrated: true }
        )
      )
    }
    expect(view.queryByTestId('row-bot-2')).not.toBeNull()
  })

  it('reorders at the slot it left when the pointer comes back from outside the window', async () => {
    const { view } = mountList()
    // Rows stand where the mounted list puts them, so a row out of the list moves the ones below.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const index = [...(this.parentElement?.children ?? [])].indexOf(this)
      return this.dataset.projectGroupHeaderId
        ? new DOMRect(10, index * 60, 240, 50)
        : new DOMRect(0, 0, 260, 600)
    })
    for (const row of view.getByTestId('bot-list').children) {
      Reflect.deleteProperty(row, 'getBoundingClientRect')
    }
    const send = (target: EventTarget, type: string, clientX: number, clientY: number) =>
      act(async () => {
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            buttons: type === 'pointerup' ? 0 : 1,
            pointerId: 3,
            pointerType: 'mouse',
            clientX,
            clientY
          })
        )
      })
    await send(view.getByTestId('row-bot-1'), 'pointerdown', 100, 25)
    await send(window, 'pointermove', 100, 170)
    await send(window, 'pointermove', 1250, 170)
    expect(view.queryByTestId('row-bot-2')).toBeNull()
    await send(window, 'pointermove', 100, 170)
    expect(view.queryByTestId('row-bot-2')).not.toBeNull()
    await send(window, 'pointerup', 100, 170)

    const updates = rpcCalls.filter((call) => call.method === 'bots.update')
    expect(updates.map((call) => call.params)).toEqual([
      { botId: 'bot-2', updates: { sidebarOrder: 0 } },
      { botId: 'bot-3', updates: { sidebarOrder: 1 } },
      { botId: 'bot-1', updates: { sidebarOrder: 2 } }
    ])
  })
})
