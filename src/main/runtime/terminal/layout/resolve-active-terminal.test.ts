import { expect, it } from 'vitest'
import { shownTerminalHandle } from '../../session-lifecycle/projection/mobile-terminal-ready-pty'
import {
  setupLayoutOwnerRuntime,
  setupTerminals,
  WORKTREE_ID
} from './orca-runtime-layout-owner-start-fixture'

const worktree = `id:${WORKTREE_ID}`

it('resolves the terminal tab the desktop shows when --terminal is omitted, not the first tab', async () => {
  const { runtime, terminals, showInWindow } = await setupTerminals(2)
  const second = terminals[1]
  await showInWindow(second!.tabId!)

  // `orca terminal send --text ...` run from this worktree's directory, without --terminal.
  const handle = await runtime.resolveActiveTerminal(worktree)

  expect(handle).toBe(second!.handle)
})

it('still refuses to guess an identity among several terminals', async () => {
  const { runtime, terminals, showInWindow } = await setupTerminals(2)
  await showInWindow(terminals[1]!.tabId!)

  await expect(
    runtime.resolveActiveTerminal(worktree, { requireUnambiguous: true })
  ).rejects.toThrow('no_active_terminal')
})

it('keeps the shown split when its focused pane duplicates an earlier live PTY', async () => {
  const { runtime } = setupLayoutOwnerRuntime()
  const first = await runtime.createTerminal(worktree)
  const shown = await runtime.createTerminal(worktree)
  const host = runtime.projectionHost()
  const group = { id: 'group', activeTabId: shown.tabId!, tabOrder: [first.tabId!, shown.tabId!] }
  const handle = shownTerminalHandle(
    {
      worktree: WORKTREE_ID,
      publicationEpoch: 'desktop:1',
      snapshotVersion: 1,
      activeGroupId: group.id,
      tabGroups: [group],
      activeTabId: 'focused',
      activeTabType: 'terminal',
      tabs: ['other', 'first', 'focused'].map((id) => ({
        type: 'terminal',
        title: 'Split',
        parentTabId: id === 'other' ? first.tabId! : shown.tabId!,
        id,
        leafId: id,
        isActive: id === 'focused'
      }))
    },
    {
      ...host,
      findPty: (_, tab) => host.ptysById.get(tab.id === 'first' ? 'pty-2' : 'pty-1') ?? null
    }
  )
  expect(handle).toBe(shown.handle)
})
