// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import { refreshBotHostGroups, useBotGroups } from '@/lib/bot-group-list'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { useHostKeyedBotSidebarEntries } from '../bot-sidebar-entry-keys'
import { useBotSidebarList } from '../sidebar/use-bot-sidebar-list'
import { useBotSidebarReorder } from '../sidebar/ordering/use-bot-sidebar-reorder'

const ROW_HEIGHT = 40
const NAMES = ['a', 'b', 'c', 'd']
type FakeHost = {
  orders: Map<string, number>
  reorders: { write: string; settle: (saves: boolean) => void }[]
  heldLists: (() => void)[] | null
}
const host = vi.hoisted((): FakeHost => ({ orders: new Map(), reorders: [], heldLists: null }))

function listGroups(): BotGroup[] {
  return NAMES.map((id) => ({
    id,
    name: id,
    hostId: 'local',
    revision: 1,
    createdAt: 1,
    folder: id,
    folderWorkspaceId: `home-${id}`,
    replyMode: { kind: 'mentions' },
    members: [],
    sidebarOrder: host.orders.get(id)
  }))
}

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    _target: unknown,
    method: string,
    params: { groupId: string; sidebarOrder: number }
  ) => {
    if (method === 'bots.groups.reorder') {
      const write = `${params.groupId}${params.sidebarOrder}`
      const saves = await new Promise<boolean>((settle) => host.reorders.push({ write, settle }))
      if (!saves) {
        throw new Error('not saved')
      }
      host.orders.set(params.groupId, params.sidebarOrder)
      emitBotsChangedWindowEvent('local')
      return { ok: true }
    }
    if (method === 'bots.groups.list') {
      const groups = listGroups()
      if (host.heldLists) {
        await new Promise<void>((resolve) => host.heldLists?.push(resolve))
      }
      return { groups }
    }
    return { bots: [] }
  }
}))

const homes = NAMES.map((id) => makeFolderWorkspace({ id: `home-${id}`, name: id }))

function List(): React.JSX.Element {
  const saved = useHostKeyedBotSidebarEntries([], useBotGroups(), homes)
  const list = useBotSidebarList(saved, null, null, false, false)
  const listRef = useRef<HTMLDivElement>(null)
  const drag = useBotSidebarReorder(list.entries, listRef, true, list.manual, list.showOrder)
  return (
    <div ref={listRef} data-testid="list">
      {list.entries.map(({ id, home }, index) => (
        <div
          key={id}
          data-name={home.name}
          data-project-group-header-id={id}
          data-project-group-header-bucket="root"
          data-project-group-header-index={index}
          data-project-group-header-drag-handle=""
          onPointerDown={(event) => drag.onHandlePointerDown(event, id)}
        />
      ))}
    </div>
  )
}

const rows = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="list"] > [data-name]')
]
const shown = (): string =>
  rows()
    .map((row) => row.dataset.name)
    .join('')
const saved = (): string =>
  NAMES.toSorted((a, b) => host.orders.get(a)! - host.orders.get(b)!).join('')

async function drag(name: string, toY: number): Promise<void> {
  const row = rows().find((candidate) => candidate.dataset.name === name)!
  const pointer = { pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 5 }
  await act(async () => {
    fireEvent.pointerDown(row, { ...pointer, clientY: rows().indexOf(row) * ROW_HEIGHT + 20 })
  })
  await act(async () => {
    fireEvent.pointerMove(window, { ...pointer, clientY: toY })
  })
  await act(async () => {
    fireEvent.pointerUp(window, { ...pointer, buttons: 0, clientY: toY })
  })
}

const sent = (): string => host.reorders.map(({ write }) => write).join(' ')

async function answerReorders(saves: boolean, count = host.reorders.length): Promise<void> {
  await act(async () => {
    host.reorders.splice(0, count).forEach(({ settle }) => settle(saves))
  })
}

beforeEach(async () => {
  host.orders = new Map(NAMES.map((id, index) => [id, index]))
  host.reorders = []
  host.heldLists = null
  useAppStore.setState({
    botSidebarView: { ...useAppStore.getState().botSidebarView, sortBy: 'manual' }
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const index = rows().indexOf(this)
    return index === -1
      ? new DOMRect(0, 0, 200, NAMES.length * ROW_HEIGHT)
      : new DOMRect(0, index * ROW_HEIGHT, 200, ROW_HEIGHT)
  })
  // Autoscroll re-arms every frame, so act() would never go idle mid-drag.
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(NAMES.length * ROW_HEIGHT)
  await refreshBotHostGroups('local')
  render(<List />)
  await act(async () => {})
  expect(shown()).toBe('abcd')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it.each([
  { move: 'straight back', first: 75, second: 5, writes: 'b0 a1 a0 b1', final: 'abcd' },
  { move: 'part of the way back', first: 115, second: 45, writes: 'b0 c1 a2 a1 c2', final: 'bacd' }
])('saves only the rows a group dragged $move mid-save changes', async (drop) => {
  await drag('a', drop.first)
  await drag('a', drop.second)
  expect(sent()).toBe(drop.writes)
  expect(shown()).toBe(drop.final)
  await answerReorders(true)
  expect(saved()).toBe(drop.final)
  expect(shown()).toBe(drop.final)
})

it('keeps the dropped order over a list read before it was saved', async () => {
  host.heldLists = []
  const olderRead = refreshBotHostGroups('local')
  await act(async () => {})
  await drag('a', 75)
  await act(async () => {
    host.heldLists?.splice(0).forEach((release) => release())
    await olderRead
  })
  expect(shown()).toBe('bacd')
  await answerReorders(true)
  expect(shown()).toBe('bacd')
  host.heldLists = null
  await drag('a', 5)
  expect(sent()).toBe('a0 b1')
  await answerReorders(true)
})

it('falls back to the last saved order when a later drop fails', async () => {
  await drag('a', 75)
  await drag('a', 115)
  await answerReorders(true, 2)
  host.heldLists = []
  await answerReorders(false)
  await act(() => vi.waitFor(() => expect(shown()).toBe('bacd')))
})
