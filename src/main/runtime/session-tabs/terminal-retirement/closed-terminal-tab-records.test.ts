import { expect, it } from 'vitest'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeSessionTabCloseReason
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { closeTabFirst } from '../../terminal/layout/bind-first-pane.test-fixture'
import {
  setupTerminals,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'

const SELECTOR = `id:${WORKTREE_ID}`
type Runtime = Awaited<ReturnType<typeof setupTerminals>>['runtime']

async function setupPublishedTab(count = 2) {
  const { runtime, terminals, showInWindow } = await setupTerminals(count)
  const [victim] = terminals
  await showInWindow(terminals.at(-1)!.tabId!)
  const list = () => runtime.parts.tabs.listMobileSessionTabs(SELECTOR)
  const row = (await list()).tabs.find(
    (tab) => tab.type === 'terminal' && tab.parentTabId === victim!.tabId
  )
  if (row?.type !== 'terminal' || !row.ptyId) {
    throw new Error('the victim tab was not published')
  }
  return {
    runtime,
    list,
    tabId: row.parentTabId,
    ptyId: row.ptyId,
    recordOf: (reason: RuntimeSessionTabCloseReason) => [{ parentTabId: row.parentTabId, reason }]
  }
}

// #40683: these closes used to publish a frame with no evidence, which clients read as a possible blip.
it('records a tab closed from a phone on the frame that drops it, and keeps the record', async () => {
  const { runtime, list, tabId, recordOf } = await setupPublishedTab()
  await runtime.parts.tabClose.closeMobileSessionTab(SELECTOR, tabId, {
    reason: 'user',
    person: 'owner'
  })

  const closed = await list()
  expect(closed.tabs).toHaveLength(1)
  expect(closed.closedTerminalSurfaces).toEqual(recordOf('user'))

  await runtime.parts.launches.createTerminal(SELECTOR, {})
  const later = await list()
  expect(later.tabs).toHaveLength(2)
  expect(later.closedTerminalSurfaces).toEqual(recordOf('user'))
})

it.each([
  { saved: 'user', sent: 'user' },
  { saved: 'cleanup', sent: 'cleanup' },
  { saved: 'pty-exit', sent: 'pty-exit' },
  // An older build saved no reason, and recorded only user closes.
  { saved: undefined, sent: 'user' }
] as const)(
  'replays a saved $saved close after a host restart as $sent',
  async ({ saved, sent }) => {
    const { runtime, list, tabId, recordOf } = await setupPublishedTab()
    await runtime.parts.tabClose.closeMobileSessionTab(SELECTOR, tabId, {
      reason: 'user',
      person: 'owner'
    })
    const session = runtime.parts.sessions.getWorkspaceSessionForWorktree(WORKTREE_ID)
    const tombstone = session?.closedTerminalTabTombstonesByTabId?.[tabId]
    if (!session || !tombstone) {
      throw new Error('the close saved no tombstone')
    }
    runtime.parts.sessions.setWorkspaceSessionForWorktree(WORKTREE_ID, {
      ...session,
      closedTerminalTabTombstonesByTabId: { [tabId]: { ...tombstone, reason: saved } }
    })
    const { closedTerminalSurfaces: _closed, ...beforeRestart } = await list()

    // A restarted host holds no snapshot, only its saved session.
    runtime.parts.tabs.mobileSessionTabsByWorktree.delete(WORKTREE_ID)
    const stored = runtime.parts.tabs.storeMobileSessionSnapshot(WORKTREE_ID, {
      ...beforeRestart,
      tabs: []
    })
    expect(stored.closedTerminalSurfaces).toEqual(recordOf(sent))
  }
)

it('records a tab whose shell exited as an exit, not a close', async () => {
  const { runtime, list, ptyId, recordOf } = await setupPublishedTab()
  await runtime.parts.exits.onPtyExit(ptyId, 0)

  expect((await list()).closedTerminalSurfaces).toEqual(recordOf('pty-exit'))
})

// An unsaved or moved tab looks like this: gone from the layout, its shell still running.
it('records nothing for a tab that is only absent', async () => {
  const { runtime, list, tabId } = await setupPublishedTab()
  closeTabFirst(runtime, { worktreeId: WORKTREE_ID, tabId })

  await expect.poll(async () => (await list()).tabs.length).toBe(1)
  expect((await list()).closedTerminalSurfaces).toBeUndefined()
})

const closers = {
  'layout command': (runtime: Runtime, tabId: string, reason: RuntimeSessionTabCloseReason) =>
    runtime.parts.layout.applyLayoutCommand({
      type: 'closeTabs',
      workspace: WORKTREE_ID,
      tabIds: [tabId],
      recordClose: reason
    }),
  'renderer intent': (runtime: Runtime, tabId: string, reason: 'user' | 'cleanup') =>
    runtime.parts.tabClose.closeTerminalSurfaceFromRenderer({
      worktreeId: WORKTREE_ID,
      target: { kind: 'tab', tabId },
      reason
    })
}

// The client already dropped its copy on the exit, so only a frame of its own can tell it the agent ended.
it.each([
  { path: 'layout command', tabs: 2, exitSaved: false },
  { path: 'layout command', tabs: 2, exitSaved: true },
  { path: 'layout command', tabs: 1, exitSaved: false },
  { path: 'renderer intent', tabs: 2, exitSaved: false },
  { path: 'renderer intent', tabs: 2, exitSaved: true }
] as const)(
  'publishes a user close of an exited tab ($path, $tabs tabs, exit saved: $exitSaved)',
  async ({ path, tabs, exitSaved }) => {
    const { runtime, list, tabId, ptyId, recordOf } = await setupPublishedTab(tabs)
    await runtime.parts.exits.onPtyExit(ptyId, 0)
    if (exitSaved) {
      await closers['layout command'](runtime, tabId, 'pty-exit')
    }
    const exited = await list()
    expect(exited.closedTerminalSurfaces).toEqual(recordOf('pty-exit'))
    const frames: RuntimeMobileSessionTabsResult[] = []
    runtime.parts.tabs.onMobileSessionTabsChanged((frame) => {
      if ('tabs' in frame) {
        frames.push(frame)
      }
    })

    await closers[path](runtime, tabId, 'user')

    await expect
      .poll(() => frames.at(-1)?.closedTerminalSurfaces, { timeout: 3000 })
      .toEqual(recordOf('user'))
    expect(frames.at(-1)!.tabs).toEqual(exited.tabs)
    expect(frames.at(-1)!.snapshotVersion).toBeGreaterThan(exited.snapshotVersion)
  }
)

it('keeps a user close when the exit is recorded after it', async () => {
  const { runtime, list, tabId, ptyId, recordOf } = await setupPublishedTab()
  await runtime.parts.tabClose.closeMobileSessionTab(SELECTOR, tabId, {
    reason: 'user',
    person: 'owner'
  })
  await runtime.parts.exits.onPtyExit(ptyId, 0)
  await closers['layout command'](runtime, tabId, 'pty-exit')

  expect((await list()).closedTerminalSurfaces).toEqual(recordOf('user'))
  expect(
    runtime.parts.sessions.getWorkspaceSessionForWorktree(WORKTREE_ID)
      ?.closedTerminalTabTombstonesByTabId?.[tabId]?.reason
  ).toBe('user')
})

// #80535: a browser that reloaded opens no terminal in a workspace its user emptied.
it.each([
  { last: 'closed by the user', exits: false, byUser: true },
  { last: 'exited after an earlier user close', exits: true, byUser: false }
])('a workspace whose last tab $last: emptied by the user = $byUser', async ({ exits, byUser }) => {
  const { runtime, terminals } = await setupTerminals(2)
  const list = () => runtime.parts.tabs.listMobileSessionTabs(SELECTOR)
  const close = (tabId: string) =>
    runtime.parts.tabClose.closeMobileSessionTab(SELECTOR, tabId, {
      reason: 'user',
      person: 'owner'
    })
  await close(terminals[0]!.tabId!)
  const [last] = (await list()).tabs
  if (last?.type !== 'terminal' || !last.ptyId) {
    throw new Error('the last tab was not published')
  }
  await (exits ? runtime.parts.exits.onPtyExit(last.ptyId, 0) : close(last.parentTabId))

  const emptied = await list()
  expect(emptied.tabs).toEqual([])
  expect(emptied.emptiedByUser === true).toBe(byUser)
})

it('does not take an older saved close for the reason a list is empty after a host restart', async () => {
  const { runtime, terminals } = await setupTerminals(2)
  await runtime.parts.tabClose.closeMobileSessionTab(SELECTOR, terminals[0]!.tabId!, {
    reason: 'user',
    person: 'owner'
  })
  const before = await runtime.parts.tabs.listMobileSessionTabs(SELECTOR)
  const [last] = before.tabs
  if (last?.type !== 'terminal' || !last.ptyId) {
    throw new Error('the last tab was not published')
  }
  await runtime.parts.exits.onPtyExit(last.ptyId, 0)
  const { closedTerminalSurfaces: _closed, ...emptied } =
    await runtime.parts.tabs.listMobileSessionTabs(SELECTOR)

  runtime.parts.tabs.mobileSessionTabsByWorktree.delete(WORKTREE_ID)
  expect((await runtime.parts.tabs.listMobileSessionTabs(SELECTOR)).emptiedByUser).toBeUndefined()

  // The first publication replays the user's close, but the saved session never held the exit.
  runtime.parts.tabs.storeMobileSessionSnapshot(WORKTREE_ID, { ...emptied, tabs: [] })
  const republished = await runtime.parts.tabs.listMobileSessionTabs(SELECTOR)
  expect(republished.closedTerminalSurfaces?.at(-1)?.reason).toBe('user')
  expect(republished.emptiedByUser).toBeUndefined()
})
