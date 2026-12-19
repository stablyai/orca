import { expect, it } from 'vitest'
import type { AgentShowResult } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { buildMirroredTerminalTabs } from '@/runtime/web-session-tabs-sync/tab-projection/terminal-build'
import {
  clientItemPane,
  itemTabChanged,
  confirmItemSession,
  itemPaneSleeping,
  itemLeafLive
} from './confirm-item-session'

const open: AgentShowResult = {
  kind: 'chat',
  orcaSessionId: 'chat-root',
  places: [],
  openPane: { worktreeId: 'folder:desk', paneKey: 'original' }
}
const current = () => false

it('rejects a chat closed after lookup even if its renderer tab is still present', async () => {
  const replies = [open, { ...open, openPane: null }]
  expect(await confirmItemSession(async () => replies.shift()!, current)).toBeNull()
})
it('rejects a terminal that sleeps or changes pane during lookup', async () => {
  const terminal: AgentShowResult = { ...open, kind: 'terminal' }
  const asleep = [terminal, { ...terminal, openPane: null }]
  expect(await confirmItemSession(async () => asleep.shift()!, current)).toBeNull()
  const moved = [
    terminal,
    { ...terminal, openPane: { worktreeId: 'folder:desk', paneKey: 'replacement' } }
  ]
  expect(await confirmItemSession(async () => moved.shift()!, current)).toBeNull()
})
it('discards a late answer after another navigation', async () => {
  let moved = false
  const pending = confirmItemSession(
    async () => open,
    () => moved
  )
  await Promise.resolve()
  moved = true
  expect(await pending).toBeNull()
  expect(await confirmItemSession(async () => open, current)).toEqual(open)
})

it('keeps sleep local to the addressed pane when a workspace is partially awake', () => {
  const records = {
    sleeping: { worktreeId: 'folder:desk', origin: 'worktree-sleep' },
    awake: { worktreeId: 'folder:desk', origin: 'live' }
  } as const
  expect(itemPaneSleeping(records, { worktreeId: 'folder:desk', paneKey: 'awake' })).toBe(false)
  expect(itemPaneSleeping(records, { worktreeId: 'folder:desk', paneKey: 'sleeping' })).toBe(true)
})

it('does not borrow a sibling PTY after a split exits', () => {
  expect(itemLeafLive(['b'], { second: 'b' }, 'first', 'a')).toBe(false)
  expect(itemLeafLive(['b'], { first: 'stale', second: 'b' }, 'first', 'a')).toBe(false)
  expect(itemLeafLive(['b'], { second: 'b' }, 'second', 'b')).toBe(true)
  expect(itemLeafLive(['b'], { second: 'b' }, 'second', 'a')).toBe(false)
})

it('retires the lookup on a new tab choice inside the original group', async () => {
  const group = { id: 'source', activeTabId: 'item' }
  const changed = itemTabChanged('source', [group])
  let groups = [group]
  const pending = confirmItemSession(
    async () => open,
    () => changed(groups)
  )
  groups = [{ ...group, activeTabId: 'newer' }]
  expect(await pending).toBeNull()
  expect(changed([{ id: 'other', activeTabId: 'newer' }, group])).toBe(false)
})

it('finds a paired host terminal under the IDs its mirror has here', () => {
  const leafId = '11111111-1111-4111-8111-111111111111'
  const snapshot: RuntimeMobileSessionTabsResult = {
    worktree: 'folder:desk',
    publicationEpoch: 'epoch',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: [
      {
        type: 'terminal',
        id: `host-tab::${leafId}`,
        parentTabId: 'host-tab',
        leafId,
        title: 'Terminal',
        status: 'ready',
        terminal: 'term_live',
        isActive: true
      }
    ]
  }
  const [mirror] = buildMirroredTerminalTabs(snapshot, 'studio mac', new Map(), {}, {}, 0, 1)
  const answer = {
    worktreeId: 'folder:desk',
    paneKey: `host-tab:${leafId}`,
    ptyId: 'host-pty',
    terminalHandle: 'term_live'
  }
  const pane = clientItemPane(answer, 'runtime:studio%20mac')
  const live = (ptyId?: string) =>
    itemLeafLive(mirror.ptyIds, mirror.layout.ptyIdsByLeafId, leafId, ptyId)

  expect(parsePaneKey(pane.paneKey)).toMatchObject({ tabId: mirror.tab.id, leafId })
  expect(live(pane.ptyId)).toBe(true)
  const replaced = { ...answer, terminalHandle: 'term_old' }
  expect(live(clientItemPane(replaced, 'runtime:studio%20mac').ptyId)).toBe(false)
  expect(clientItemPane(answer, 'local')).toBe(answer)
})
