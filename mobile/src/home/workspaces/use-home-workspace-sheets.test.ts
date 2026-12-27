// Data loss: a forced delete from Home must reach the computer the pressed row is on, and a row a
// delete took must come back when it fails. The controller and its sheets are the computer page's.
import { createElement, Fragment, type ComponentProps } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostRowSheets } from '../../host-screen/host-screen-view'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileHomeData } from '../use-mobile-home-data'
import { useHomeWorkspaceSheets, withoutTakenRows } from './use-home-workspace-sheets'

type SheetsProps = ComponentProps<typeof HostRowSheets>
const page = vi.hoisted(() => ({
  mounted: new Map<string, SheetsProps>(),
  gates: { compatVerdict: { kind: 'ok' }, statusPending: false }
}))

vi.mock('expo-router', () => ({ useRouter: () => ({ push: () => {} }) }))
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
let home: ReturnType<typeof useHomeWorkspaceSheets>
let renderer: ReactTestRenderer | undefined

const Home = () => {
  const data = mountFixture<MobileHomeData>({
    homeFocused: true,
    sortedHosts: [{ id: 'a' }, { id: 'b' }],
    worktreeInfo: infos
  })
  home = useHomeWorkspaceSheets(data, 0)
  return createElement(Fragment, null, ...home.sheets)
}
const listed = (hostId: string) => withoutTakenRows(infos[hostId], home.taken).rows
// The sheets load with the first press.
const swipeOnB = () =>
  act(async () => {
    home.pressRow({ row, hostId: 'b', swiped: true })
    await import('../../host-screen/host-screen-view')
    await new Promise((resolve) => setImmediate(resolve))
  })
const deleteOnB = (isTaken: boolean) =>
  act(() => page.mounted.get('b')?.onRowTaken('b', row, isTaken))

beforeEach(() => {
  page.gates.statusPending = false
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

it('shows the row again when its delete fails', async () => {
  await swipeOnB()
  deleteOnB(true)
  deleteOnB(false)
  expect(listed('b')).toEqual([row])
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

it('shows no sheet until the computer first says whether it is compatible', async () => {
  page.gates.statusPending = true
  await swipeOnB()
  expect(page.mounted.has('b')).toBe(false)
  page.gates.statusPending = false
  await act(async () => renderer?.update(createElement(Home)))
  expect(page.mounted.has('b')).toBe(true)
})
