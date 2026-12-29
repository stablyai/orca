import { expect, it } from 'vitest'
import {
  setupTerminals,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { SavedTerminalClose } from './saved-terminal-close'
import { TerminalPaneClose } from './terminal-pane-close'

it('keeps a replacement that binds to an empty split before its queued close commits', async () => {
  const { runtime, store, terminals } = await setupTerminals(1)
  const { host, records, sessions, tabs, stops } = runtime.parts
  const split = await runtime.parts.launches.splitTerminal(terminals[0]!.handle, {
    direction: 'horizontal'
  })
  const tabId = split.tabId
  const leafId = split.leafId!
  const layout = store.getWorkspaceSession().terminalLayoutsByTabId[tabId]!
  const bindings = (layout.ptyIdsByLeafId ??= {})
  delete bindings[leafId]
  const saved = new SavedTerminalClose({ host, records, sessions, tabs, stops: () => stops })
  const close = new TerminalPaneClose(runtime.parts, saved)
  const queued = close.close(WORKTREE_ID, { kind: 'pane', tabId, leafId })
  bindings[leafId] = 'new-process'
  await expect(queued).rejects.toThrow('terminal_pane_owner_changed')
  expect(store.getWorkspaceSession().terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId]).toBe(
    'new-process'
  )
})

it('refuses to close a pane with the handle of its running sibling', async () => {
  const { runtime, store, terminals } = await setupTerminals(1)
  const first = terminals[0]!
  const split = await runtime.parts.launches.splitTerminal(first.handle, {
    direction: 'horizontal'
  })
  const answer = await runtime.parts.tabClose.closeMobileSessionTab(
    `id:${WORKTREE_ID}`,
    `${split.tabId}::${split.leafId}`,
    { reason: 'user', person: 'owner', expectedTerminalHandle: first.handle }
  )
  expect(answer.refusalReason).toBe('stale-terminal')
  const layout = store.getWorkspaceSession().terminalLayoutsByTabId[split.tabId]!
  expect(layout.ptyIdsByLeafId?.[split.leafId!]).toBe('pty-2')
})
