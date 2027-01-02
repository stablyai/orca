// Data loss: Delete on a failed delete's message overrides that workspace's archive script, and acts on its path.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountFixture } from '../../test-support/mount-fixture'
import {
  RpcClientContext,
  type RpcClientContextValue
} from '../../transport/connection/rpc-client-context-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { HostScreenOverlays } from '../host-screen-overlays'
import type { HostScreenController } from '../use-host-screen-controller'
import type { HostScreenState } from '../use-host-screen-state'
import { useWorktreeDeleteFailure } from './use-worktree-delete-failure'

vi.mock('react-native', () => ({
  Modal: 'Modal',
  Platform: { OS: 'ios', select: (choices: { ios?: unknown }) => choices.ios },
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
// Drawers without their animations.
vi.mock('../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: (props: { visible: boolean; children: ReactNode }) =>
    props.visible ? props.children : null
}))
vi.mock('../../components/bottom-drawer/keyed-bottom-drawer', () => ({
  KeyedBottomDrawer: (props: { sheet: unknown; children: (sheet: unknown) => ReactNode }) =>
    props.sheet ? props.children(props.sheet) : null
}))
vi.mock('../../components/hook-trust/OrcaHookTrustDrawer', () => ({
  OrcaHookTrustDrawer: 'Question',
  SheetAnnouncement: () => null
}))
vi.mock('../../components/sheets/ActionSheetModal', () => ({ ActionSheetContent: 'RowMenu' }))
// The rest of the screen part has no share in these sheets.
vi.mock('../../platform/external-links/external-link', () => ({ openExternalLink: () => {} }))
vi.mock('../../navigation/workspace-execution-host', () => ({}))
vi.mock('../../worktree/execution-hosts/workspace-server', () => ({
  useWorkspaceServer: () => ({})
}))
vi.mock('../../components/controls/MobilePendingButton', () => ({ MobilePendingButton: 'Button' }))
// Each press here counts at once; these hold back only a quick second tap.
vi.mock('../../components/bottom-drawer/ReadFirst', () => ({
  ReadFirst: (props: { children: ReactNode }) => props.children
}))
vi.mock('../../components/bottom-drawer/second-tap-guard', () => ({
  useHoldTaps: () => () => {},
  useReadBeforePress: () => () => true
}))
vi.mock('../../components/list/use-tap-after-flick', () => ({
  useTapAfterFlick: (onPress: () => void) => ({ onPress })
}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => {} }))
vi.mock('../../components/icons/MobileRepoIcon', () => ({ MobileRepoIcon: () => null }))
vi.mock('../../new-workspace/creation/modal/NewWorktreeModalController', () => ({
  NewWorktreeModalController: () => null
}))
vi.mock('../../host-new-worktree-session-route', () => ({}))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({ HostUpdateToast: () => null }))
vi.mock('../catalog/host-repo-looks', () => ({ useRepoLookById: () => new Map() }))
vi.mock('../host-new-bot-sheet', () => ({ HostNewBotSheet: () => null }))
vi.mock('../../components/feedback/TransientToast', () => ({
  TransientToast: () => null,
  useTransientToast: () => ({ message: null, showToast: () => {} })
}))
vi.mock('../../session/chat-move/use-mobile-chat-move', () => ({
  useMobileChatMove: () => ({ actions: [], sheet: null })
}))
vi.mock('../workspace-options/workspace-options-sheet', () => ({
  WorkspaceOptionsSheet: () => null
}))
vi.mock('./use-workspace-hand-to-bot', () => ({ useWorkspaceHandToBot: () => ({}) }))
vi.mock('./use-workspace-row-menu-actions', () => ({ useWorkspaceRowMenuActions: () => [] }))
vi.mock('./workspace-delete-confirm-sheet', () => ({}))
vi.mock('./workspace-details-sheet', () => ({ WorkspaceDetailsSheet: () => null }))
vi.mock('./workspace-rename-sheet', () => ({}))
vi.mock('./workspace-status-sheet', () => ({}))

const PAUSE_MS = 600
const client = mountFixture<RpcClient>({})
const otherClient = mountFixture<RpcClient>({})
const row = (name: string) =>
  mountFixture<Worktree>({ displayName: name, repo: 'acme', branch: 'main', path: `/w/${name}` })

let time = 1_700_000_000_000
let view: { client: RpcClient; menu: boolean; asks: boolean }
let openClients: RpcClient[]
let deleted: string[]
let failures: ReturnType<typeof useWorktreeDeleteFailure>
let screen: ReactTestRenderer

const connections = mountFixture<RpcClientContextValue>({
  getAllClients: () => openClients.map((open) => ({ hostId: 'host', client: open }))
})
const Screen = () => {
  failures = useWorktreeDeleteFailure(
    view.client,
    mountFixture<HostScreenState>({ clientRef: { current: view.client }, setActionError: () => {} })
  )
  const controller = mountFixture<HostScreenController>({
    actions: {
      ...failures,
      archiveTrustRequest: view.asks ? {} : null,
      deleteDespiteArchiveHookFailure: ({ item }) => deleted.push(item.path)
    },
    catalog: {},
    hidden: false,
    sectionsResult: {},
    state: { actionTarget: view.menu ? row('menu') : null, confirmDelete: null }
  })
  return createElement(HostScreenOverlays, {
    controller,
    bottomBarHeight: 0,
    failureComputer: 'Studio'
  })
}
const draw = () =>
  createElement(RpcClientContext.Provider, { value: connections }, createElement(Screen))
const show = (change: Partial<typeof view>) =>
  act(() => {
    view = { ...view, ...change }
    screen.update(draw())
  })
const fail = (name: string) =>
  act(() =>
    failures.reportScriptFailure(
      { hostId: 'host', rowClient: client, desktopClient: client },
      row(name),
      { message: 'exited 1' },
      true
    )
  )
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
const all = (type: string) => screen.root.findAll((node) => String(node.type) === type)
const texts = (): unknown[] => all('Text').map(({ props }) => props.children)
const offersDelete = () => all('Button').some(({ props }) => props.label === 'Delete')
const pressOf = (label: string): (() => void) | undefined =>
  all('Button').find(({ props }) => props.label === label)?.props.onPress

beforeEach(() => {
  // Later than any pause the test before left behind.
  time += 60_000
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: time })
  view = { client, menu: false, asks: false }
  openClients = [client]
  deleted = []
  act(() => {
    screen = create(draw())
  })
})

afterEach(() => {
  act(() => screen.unmount())
  vi.useRealTimers()
})

it('deletes once, and only the workspace whose path and computer it shows', () => {
  fail('one')
  expect(texts()).toContain('Studio · /w/one')
  const press = pressOf('Delete')
  act(() => {
    press?.()
    press?.()
  })
  expect(deleted).toEqual(['/w/one'])
  expect(texts()).toEqual([])
})

// Another workspace may be at the path after a wait.
it.each([
  { waited: 999, failed: ['one'], button: 'Delete', sent: ['/w/one'] },
  { waited: 1000, failed: ['one'], button: 'OK', sent: [] },
  { waited: 999, failed: ['one', 'two'], button: 'OK', sent: [] }
])('offers only $button after $waited ms behind a menu, with $failed failed', (scenario) => {
  show({ menu: true })
  scenario.failed.forEach(fail)
  wait(scenario.waited - PAUSE_MS)
  show({ menu: false })
  wait(PAUSE_MS)
  expect(texts()).toContain('Failed to delete "one"')
  expect(offersDelete()).toBe(scenario.button === 'Delete')
  act(() => pressOf(scenario.button)?.())
  expect(deleted).toEqual(scenario.sent)
})

it('takes Delete from an open message when another failure joins, and gives the next one none', () => {
  fail('one')
  expect(offersDelete()).toBe(true)
  fail('two')
  for (const name of ['one', 'two']) {
    expect(texts()).toContain(`Failed to delete "${name}"`)
    expect(offersDelete()).toBe(false)
    act(() => pressOf('OK')?.())
    wait(PAUSE_MS)
  }
  expect(texts()).toEqual([])
  expect(deleted).toEqual([])
})

it('sends nothing for a press on Delete between another failure and the redraw', () => {
  fail('one')
  const press = pressOf('Delete')
  expect(press).toBeDefined()
  act(() => {
    failures.reportDeleteFailure(client, row('two'), { message: 'Git is busy' })
    press?.()
  })
  expect(deleted).toEqual([])
})

// A failure must not rise over the confirm's Delete, nor a question wait unseen for another workspace.
it('opens a script question at once over a menu, and a failure over neither', () => {
  show({ menu: true })
  fail('one')
  wait(PAUSE_MS)
  expect(texts()).toEqual([])
  show({ asks: true })
  expect(all('RowMenu')).toHaveLength(1)
  expect(all('Question')[0].props.visible).toBe(true)
  show({ menu: false })
  wait(PAUSE_MS)
  expect(texts()).toEqual([])
  show({ asks: false })
  wait(PAUSE_MS)
  expect(texts()).toContain('Failed to delete "one"')
})

it('drops the failures of a replaced connection, and keeps those of a live one', () => {
  openClients = [client, otherClient]
  fail('one')
  show({ client: otherClient })
  show({ client })
  expect(failures.deleteFailure).not.toBeNull()
  openClients = [otherClient]
  show({ client: otherClient })
  show({ client })
  expect(failures.deleteFailure).toBeNull()
})

it('explains why a timed-out archive kept the workspace without offering another delete', () => {
  act(() =>
    failures.reportDeleteFailure(client, row('one'), {
      message:
        'The archive script timed out and Orca could not confirm that its processes stopped. Check them before retrying removal. Branch kept.'
    })
  )
  expect(texts()).toContain(
    'The archive script timed out and Orca could not confirm that it stopped, so the workspace was kept. Check for running processes, then try again. Branch kept.'
  )
  expect(offersDelete()).toBe(false)
  act(() => pressOf('OK')?.())
  expect(deleted).toEqual([])
})
