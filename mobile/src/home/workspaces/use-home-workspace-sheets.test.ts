// Data loss: a forced delete from Home must reach the computer the pressed row is on, and a row a
// delete took must come back when it fails. The controller and its sheets are the computer page's.
import { createElement, Fragment, type ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostRowSheets } from '../../host-screen/host-screen-view'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import { acceptedDeletes } from '../../worktree/catalog/accepted-deletes'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileHomeData } from '../use-mobile-home-data'
import { useHomeWorkspaceSheets, withoutTakenRows } from './use-home-workspace-sheets'

type SheetsProps = ComponentProps<typeof HostRowSheets>
type Page = {
  mounted: Map<string, SheetsProps>
  pushed: string[]
  named: string[]
  gates: { compatVerdict: { kind: string }; statusPending: boolean }
}
const page = vi.hoisted<Page>(() => ({
  mounted: new Map(),
  pushed: [],
  named: [],
  gates: { compatVerdict: { kind: 'ok' }, statusPending: false }
}))

vi.mock('expo-router', () => ({
  useRouter: () => ({ push: (href: string) => page.pushed.push(href) })
}))
vi.mock('./use-home-workspace-sections', () => ({
  homeComputerTitle: ({ name }: { name: string }) => {
    page.named.push(name)
    return name
  }
}))
vi.mock('../../components/list/SwipeRowActions', () => ({ closeSwipedRow: () => {} }))
vi.mock('../../host-screen/host-screen-view', () => ({
  HostRowSheets: (props: SheetsProps) => {
    page.mounted.set(props.press.hostId, props)
    return null
  }
}))
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: {}, state: 'connected' })
}))
vi.mock('../../transport/connection/host-status-gates', () => ({
  useHostStatusGates: () => page.gates
}))

const row = mountFixture<Worktree>({
  worktreeId: 'repo-1::/w/feature',
  repoId: 'repo-1',
  repo: 'marlin',
  displayName: 'feature',
  branch: 'feature',
  path: '/w/feature'
})
const lists = (hostId: string, rows: Worktree[]): HostWorktreeInfo => ({
  hostId,
  totalWorktrees: rows.length,
  activeCount: 0,
  rows
})

let infos: Record<string, HostWorktreeInfo>
let listShown: boolean
let hosts: { id: string; name: string }[]
let home: ReturnType<typeof useHomeWorkspaceSheets>
let renderer: ReactTestRenderer | undefined

const Home = () => {
  const data = mountFixture<MobileHomeData>({
    homeFocused: true,
    sortedHosts: hosts,
    worktreeInfo: infos
  })
  home = useHomeWorkspaceSheets(data, listShown, 0)
  return createElement(Fragment, null, ...home.sheets)
}
const listed = (hostId: string) =>
  withoutTakenRows(infos[hostId], home.taken[hostId] ?? new Map()).rows
const redraw = () => act(async () => renderer?.update(createElement(Home)))
// The sheets load with the first press.
const swipeOnB = () =>
  act(async () => {
    home.pressRow({ row, hostId: 'b', swiped: true })
    await import('../../host-screen/host-screen-view')
    await new Promise((resolve) => setImmediate(resolve))
  })
const deleteOnB = (isTaken: boolean | 'deleted', deleted = row) =>
  act(() => page.mounted.get('b')?.onRowTaken('b', deleted, isTaken))
/** B's list lands, from a read that began after `seen` accepted deletes: all of them unless given. */
const listOnB = (rows: Worktree[], seen = acceptedDeletes(), more?: Partial<HostWorktreeInfo>) => {
  infos = { ...infos, b: { ...lists('b', rows), deletesSeen: seen, ...more } }
  act(() => renderer?.update(createElement(Home)))
}

beforeEach(() => {
  listShown = true
  hosts = [
    { id: 'a', name: 'Studio' },
    { id: 'b', name: 'Travel' }
  ]
  page.pushed = []
  page.named = []
  page.gates = { compatVerdict: { kind: 'ok' }, statusPending: false }
  page.mounted.clear()
  infos = { a: lists('a', [row]), b: lists('b', [row]) }
  act(() => {
    renderer = create(createElement(Home))
  })
})

afterEach(() => {
  act(() => renderer?.unmount())
})

it('confirms and hides only on the pressed computer when two list the same workspace id', async () => {
  await swipeOnB()
  expect([...page.mounted.values()].map(({ press }) => [press.hostId, press.row])).toEqual([
    ['b', row]
  ])
  deleteOnB(true)
  expect(listed('a')).toEqual([row])
  expect(listed('b')).toEqual([])
})

// Data loss: a failure's Delete names its computer, and a renamed one may have given its name to another.
it("names a failure's computer as it is called now, not when its row was pressed", async () => {
  await redraw()
  expect(page.named).toEqual([])
  await swipeOnB()
  expect(page.mounted.get('b')?.failureComputer).toBe('Travel')
  // Home redraws for much else; only its computers or a new press change the name.
  await redraw()
  await redraw()
  expect(page.named).toEqual(['Travel'])
  hosts = [hosts[0], { id: 'b', name: 'Desk' }]
  await redraw()
  expect(page.mounted.get('b')?.failureComputer).toBe('Desk')
  expect(page.named).toEqual(['Travel', 'Desk'])
})

it('shows the row again when its delete fails', async () => {
  await swipeOnB()
  deleteOnB(true)
  deleteOnB(false)
  expect(listed('b')).toEqual([row])
  // An empty entry would filter this computer's list on every later update.
  expect(home.taken).toEqual({})
})

it('shows a row again when its accepted delete fails before the next list', async () => {
  await swipeOnB()
  deleteOnB(true)
  // A script may run for minutes; no list shows the row meanwhile.
  listOnB([row])
  expect(listed('b')).toEqual([])
  const before = acceptedDeletes()
  deleteOnB('deleted')
  listOnB([row], before)
  expect(listed('b')).toEqual([])
  listOnB([row])
  expect(listed('b')).toEqual([row])
  expect(home.taken).toEqual({})
})

it('keeps quick deletes hidden until a list read after them, though an earlier read was replaced', async () => {
  const other = { ...row, worktreeId: 'repo-1::/w/other' }
  await swipeOnB()
  listOnB([row, other])
  deleteOnB(true)
  deleteOnB(true, other)
  deleteOnB('deleted')
  // The read for the first delete was replaced, so nothing new landed.
  await redraw()
  deleteOnB('deleted', other)
  await redraw()
  expect(listed('b')).toEqual([])
  // The first is gone; the second failed.
  listOnB([other])
  expect(listed('b')).toEqual([other])
})

it('keeps a deleted row hidden through a failed read, and lets the next good one decide', async () => {
  await swipeOnB()
  const before = acceptedDeletes()
  deleteOnB(true)
  deleteOnB('deleted')
  // A failed read keeps the last list.
  listOnB([row], before, { catalogUnavailable: true, staleCounts: true })
  expect(listed('b')).toEqual([])
  listOnB([row])
  expect(listed('b')).toEqual([row])
})

it('frees a WSL row by its own list, not by the computer’s', async () => {
  const wslRow = { ...row, hostId: 'runtime:wsl' as const }
  const wsl = (deletesSeen: number) => ({
    wslWorkspaces: [{ hostId: wslRow.hostId, deletesSeen, rows: [wslRow] }]
  })
  const wslListed = () =>
    withoutTakenRows(infos.b, home.taken.b ?? new Map()).wslWorkspaces?.[0]?.rows
  await swipeOnB()
  const before = acceptedDeletes()
  listOnB([], before, wsl(before))
  deleteOnB(true, wslRow)
  deleteOnB('deleted', wslRow)
  listOnB([], acceptedDeletes(), wsl(before))
  expect(wslListed()).toEqual([])
  listOnB([], acceptedDeletes(), wsl(acceptedDeletes()))
  expect(wslListed()).toEqual([wslRow])
})

it('stops hiding a row once its computer no longer lists it', async () => {
  await swipeOnB()
  deleteOnB(true)
  infos = { ...infos, b: lists('b', []) }
  act(() => renderer?.update(createElement(Home)))
  // The same id listed later is a new workspace.
  infos = { ...infos, b: lists('b', [row]) }
  act(() => renderer?.update(createElement(Home)))
  expect(listed('b')).toEqual([row])
})

it('drops a press the user moved on from, so no Delete confirm opens later', async () => {
  page.gates.statusPending = true
  await swipeOnB()
  listShown = false
  await redraw()
  listShown = true
  page.gates.statusPending = false
  await redraw()
  expect(page.mounted.get('b')?.asked ?? false).toBe(false)
})

it('opens the update page only while the list is still on screen', async () => {
  page.gates.statusPending = true
  await swipeOnB()
  listShown = false
  page.gates = { compatVerdict: { kind: 'blocked' }, statusPending: false }
  await redraw()
  expect(page.pushed).toEqual([])
  listShown = true
  await redraw()
  await swipeOnB()
  expect(page.pushed).toEqual(['/h/b'])
})

it('keeps a running delete mounted but paused while its computer checks or needs an update', async () => {
  await swipeOnB()
  await act(async () => page.mounted.get('b')?.onOpenChange('b', true))
  expect(page.mounted.get('b')?.paused).toBe(false)
  page.gates = { compatVerdict: { kind: 'blocked' }, statusPending: false }
  await redraw()
  expect(page.mounted.get('b')?.paused).toBe(true)
  page.gates = { compatVerdict: { kind: 'ok' }, statusPending: false }
  await redraw()
  expect(page.mounted.get('b')?.paused).toBe(false)
})
