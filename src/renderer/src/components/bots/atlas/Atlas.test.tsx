// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../../shared/bots/bot-chat-tree'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type * as SessionOpen from '../bot-session-open'
import { SidebarBotsSection } from '../SidebarBotsSection'
import {
  empty,
  groupRows,
  observe,
  ownerKey,
  removeFolder,
  restore,
  storageKey,
  toggle
} from './model'

const { rpc, jump } = vi.hoisted(() => ({ rpc: vi.fn(), jump: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('../bot-session-open', async (original) => ({
  ...(await original<typeof SessionOpen>()),
  openBotSession: jump
}))

const bots: Bot[] = Array.from({ length: 40 }, (_, i) => ({
  id: `b${i}`,
  hostId: 'local',
  name: 'Studio',
  folder: `f${i}`,
  folderWorkspaceId: `fw${i}`,
  agent: 'codex',
  avatar: null,
  paused: false,
  members: [],
  slack: null,
  linear: null,
  github: null,
  notifications: { needsPermission: false, taskComplete: false, couldNotFinish: false },
  chatSessionId: `home${i}`,
  sidebarOrder: i,
  createdAt: 1,
  updatedAt: 1
}))
const now = Date.now()
function chat(i: number, j: number): BotChatTreeChat {
  const chatId = j === 0 ? `home${i}` : `side${i}-${j}`
  return {
    chatId,
    title: 'Progress?',
    live: 'idle',
    origin: j === 0 ? 'home' : 'side',
    closed: false,
    unread: true,
    turnDone: { paneKey: chatId, at: now - 10000 },
    tab: true,
    lastActiveAt: now - i,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}
const parent = 'folder:1',
  account = 'folder:2'
const layout = {
  ...empty,
  enabled: true,
  folders: [
    { id: parent, name: 'Studio', parent: null },
    { id: account, name: 'Channel', parent }
  ],
  assignments: Object.fromEntries(bots.map((b) => [ownerKey(b.hostId, b.id), account])),
  folded: [parent, account]
}

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
})

it('scopes duplicate names, shares and hosts and preserves bots on removal', () => {
  const share = { accountId: 'viewer', shareId: 'a' }
  const keys = [
    ownerKey('local', 'a'),
    ownerKey('runtime:x', 'a'),
    ownerKey('host', 'a', share),
    ownerKey('host', 'a', { ...share, accountId: 'other' }),
    ownerKey('alias', 'a', share)
  ]
  const rows = groupRows(
    { ...empty, pinned: toggle([], keys[1]) },
    keys.map((id) => ({ id })),
    (e) => e.id
  )
  expect(rows.slice(1).map((r) => r.id)).toEqual([keys[1], keys[0], keys[2], keys[3]])
  expect(
    groupRows(removeFolder(layout, parent), bots, (b) => ownerKey(b.hostId, b.id))
  ).toHaveLength(41)
  expect(restore(JSON.stringify(layout))).toEqual(layout)
  expect(restore('{"folders":null}')).toEqual(empty)
})

it('keeps a single explicit need, ignores worker traffic, legacy history, closed and automated work', () => {
  const c = chat(0, 1)
  const initial = observe([c], {}, true)
  expect(initial.notices).toEqual([])
  const question = { ...c, live: 'needs-you' as const, unread: false }
  const done = { ...c, turnDone: { ...c.turnDone!, at: now } }
  expect(
    observe([done, question, done], initial.history, false).notices.map((n) => n.kind)
  ).toEqual(['ask'])
  const mine = { ...question, person: { accountId: 'viewer', name: 'Studio' } }
  expect(observe([mine], {}, true, 'viewer').notices).toHaveLength(1)
  expect(observe([mine], {}, true, 'other').notices).toHaveLength(0)
  const legacy = { ...c, turnDone: undefined }
  const imported = observe([legacy], {}, true)
  expect(imported.notices).toEqual([])
  const reset = observe([{ ...legacy, unread: false }], imported.history, false)
  expect(observe([legacy], reset.history, false).notices[0]?.kind).toBe('update')
  const background = { ...c, runningTotal: 1 }
  expect(
    observe(
      [
        background,
        { ...question, closed: true },
        { ...question, origin: 'automation' },
        { ...question, tab: false },
        { ...question, homeOf: 'Other' },
        { ...done, live: 'replying' }
      ],
      initial.history,
      false
    ).notices
  ).toEqual([])
  const read = observe([{ ...done, unread: false }], initial.history, false)
  expect(observe([done], read.history, false).notices).toEqual([])
})

it('routes 200 chats through the native section, folds, jump, ack, restart and opt-out', async () => {
  const trees = new Map(bots.map((b, i) => [b.id, Array.from({ length: 5 }, (_, j) => chat(i, j))]))
  const reads = new Set<string>()
  rpc.mockImplementation(async (_host, method, args) => {
    if (method === 'bots.list') {
      return { bots }
    }
    if (method === 'bots.chatTree') {
      reads.add(args.botId)
      return { chats: structuredClone(trees.get(args.botId)), workspaceChats: {} }
    }
    return { groups: [], unseen: {} }
  })
  useAppStore.setState({
    settings: getDefaultSettings('/fixture'),
    folderWorkspaces: bots.map((b) =>
      makeFolderWorkspace({
        id: b.folderWorkspaceId,
        name: b.name,
        folderPath: `/fixture/${b.id}`,
        projectGroupId: 'bots'
      })
    )
  })
  publishBots(bots)
  localStorage.setItem(storageKey, JSON.stringify(layout))
  const mount = () =>
    render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <SidebarBotsSection onOpenBot={() => {}} />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
  const view = mount()
  await waitFor(() => expect(reads.size).toBe(40))
  await waitFor(() => expect(localStorage.length).toBeGreaterThanOrEqual(41))
  expect(screen.queryByLabelText(/完成未读/)).toBeNull()
  const notify = () =>
    act(() => {
      emitBotsChangedWindowEvent('local', { botIds: ['b2', 'b32'], kinds: ['status'] })
    })
  const change = (id: string, j: number, delta: Partial<BotChatTreeChat>) => {
    const list = trees.get(id)!
    list[j] = { ...list[j], ...delta }
  }
  change('b32', 1, { live: 'needs-you' })
  change('b2', 2, { live: 'needs-you' })
  change('b2', 3, { turnDone: { paneKey: 'result', at: now } })
  notify()
  const ask = await screen.findByLabelText('待答 2', {}, { timeout: 5000 })
  expect(screen.getAllByLabelText('完成未读 1')).toHaveLength(1)
  fireEvent.click(ask)
  expect(jump).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'b32', hostId: 'local' }),
    'side32-1'
  )
  expect(screen.getByLabelText('待答 2')).toBe(ask)
  fireEvent.click(screen.getByText('Studio'))
  expect(screen.getAllByLabelText('待答 2')).toHaveLength(1)
  expect(screen.getByText('Channel')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('完成未读 1'))
  expect(jump).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b2' }), 'side2-3')
  view.unmount()
  mount()
  await screen.findByLabelText('完成未读 1', {}, { timeout: 5000 })
  expect(screen.getByText('Channel')).toBeTruthy()
  act(() => useAppStore.setState({ acknowledgedAgentsByPaneKey: { unrelated: now } }))
  expect(screen.getByLabelText('完成未读 1')).toBeTruthy()
  act(() => useAppStore.setState({ acknowledgedAgentsByPaneKey: { result: now } }))
  await waitFor(() => expect(screen.queryByLabelText(/完成未读/)).toBeNull())
  change('b32', 1, { live: 'replying' })
  notify()
  await screen.findByLabelText('待答 1', {}, { timeout: 5000 })
  fireEvent.click(screen.getByLabelText('关闭 Bot Atlas 分组'))
  expect(screen.queryByText('Channel')).toBeNull()
  expect(screen.queryByLabelText('待答 1')).toBeNull()
  expect(restore(localStorage.getItem(storageKey)).enabled).toBe(false)
}, 20000)
