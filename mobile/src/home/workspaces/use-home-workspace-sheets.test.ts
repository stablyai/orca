// Data loss: a forced delete from Home must reach the computer the pressed row is on, and a row a
// delete took must come back when it fails. The controller and its sheets are the computer page's.
import { createElement, Fragment } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HostScreenProps } from '../../host-screen/use-host-screen-controller'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileHomeData } from '../use-mobile-home-data'
import { useHomeWorkspaceSheets, withoutTakenRows } from './use-home-workspace-sheets'

const page = vi.hoisted(() => ({
  mounted: new Map<string, HostScreenProps>(),
  confirming: new Map<string, unknown>()
}))

vi.mock('expo-router', () => ({ useRouter: () => ({ push: () => {} }) }))
vi.mock('../../components/list/SwipeRowActions', () => ({ closeSwipedRow: () => {} }))
vi.mock('../../host-screen/host-screen-overlays', () => ({ HostScreenOverlays: () => null }))
vi.mock('../../host-screen/host-screen-view', () => ({ HostNoticeToast: () => null }))
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: null, state: 'connected' })
}))
vi.mock('../../transport/connection/host-status-gates', () => ({
  useHostStatusGates: () => ({ compatVerdict: { kind: 'ok' } })
}))
vi.mock('../../host-screen/use-host-screen-controller', () => ({
  useHostScreenController: (props: HostScreenProps) => {
    const hostId = props.hostId ?? ''
    page.mounted.set(hostId, props)
    return {
      actions: {},
      state: {
        actionError: '',
        actionTarget: null,
        setActionTarget: () => {},
        setConfirmDelete: (row: unknown) => page.confirming.set(hostId, row)
      }
    }
  }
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
const swipeOnB = () => act(() => home.pressRow({ row, hostId: 'b', swiped: true }))
const deleteOnB = (isTaken: boolean) => act(() => page.mounted.get('b')?.onRowTaken?.(row, isTaken))

beforeEach(() => {
  page.mounted.clear()
  page.confirming.clear()
  infos = { a: lists('a', [row]), b: lists('b', [row]) }
  act(() => {
    renderer = create(createElement(Home))
  })
})

afterEach(() => {
  act(() => renderer?.unmount())
})

it('confirms and hides only on the pressed computer when two list the same workspace id', () => {
  swipeOnB()
  expect([...page.confirming]).toEqual([['b', row]])
  deleteOnB(true)
  expect(listed('a')).toEqual([row])
  expect(listed('b')).toEqual([])
})

it('shows the row again when its delete fails', () => {
  swipeOnB()
  deleteOnB(true)
  deleteOnB(false)
  expect(listed('b')).toEqual([row])
})

it('stops hiding a row once its computer no longer lists it', () => {
  swipeOnB()
  deleteOnB(true)
  infos = { ...infos, b: lists('b', []) }
  act(() => renderer?.update(createElement(Home)))
  // The same id listed later is a new workspace.
  infos = { ...infos, b: lists('b', [row]) }
  act(() => renderer?.update(createElement(Home)))
  expect(listed('b')).toEqual([row])
})
