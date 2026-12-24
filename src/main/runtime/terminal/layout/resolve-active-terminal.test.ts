import { expect, it } from 'vitest'
import { shownTerminalHandle } from '../../session-lifecycle/projection/mobile-terminal-ready-pty'
import {
  OTHER_WORKTREE_ID,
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

it('resolves the shown terminal tab when the CLI names no workspace, never as an identity', async () => {
  const { runtime, terminals, showInWindow } = await setupTerminals(2)
  await showInWindow(terminals[1]!.tabId!)

  // `orca terminal send --text ...` run outside every workspace, or on a paired host.
  expect(await runtime.resolveActiveTerminal()).toBe(terminals[1]!.handle)
  await expect(
    runtime.resolveActiveTerminal(undefined, { requireUnambiguous: true })
  ).rejects.toThrow('no_active_terminal')
})

it.each([
  ['a window shows both workspaces', true],
  ['no window is attached', false]
])(
  "a call naming no workspace gets the focused one's shown tab when %s",
  async (_case, attached) => {
    // Terminals [A1, A2, B1, B2] in workspaces A and B; the desktop focuses B.
    const workspaces = [WORKTREE_ID, OTHER_WORKTREE_ID]
    const { runtime, terminals, showInWindow, focus } = await setupTerminals(
      2,
      undefined,
      workspaces
    )
    if (attached) {
      await showInWindow(terminals[1]!.tabId!, terminals[3]!.tabId!)
    }
    focus(OTHER_WORKTREE_ID)

    // A window shows B2; without one, B's session has B1 active.
    expect(await runtime.resolveActiveTerminal()).toBe(terminals[attached ? 3 : 2]!.handle)
  }
)

it.each([
  ['a window shows both workspaces', true],
  ['no window is attached', false]
])(
  "a call naming no workspace keeps to the focused one's terminals while it shows a file when %s",
  async (_case, attached) => {
    // Terminals [A1, A2, B1, B2]; the desktop focuses B, whose shown tab is a file.
    const { runtime, terminals, showInWindow, openEditor, focus } = await setupTerminals(
      2,
      undefined,
      [WORKTREE_ID, OTHER_WORKTREE_ID]
    )
    const editorTabId = await openEditor(OTHER_WORKTREE_ID)
    if (attached) {
      await showInWindow(terminals[1]!.tabId!, editorTabId)
    }
    focus(OTHER_WORKTREE_ID)

    expect(await runtime.resolveActiveTerminal()).toBe(terminals[2]!.handle)
  }
)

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
