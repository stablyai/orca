import { expect, it } from 'vitest'
import { setupTerminals, WORKTREE_ID } from './orca-runtime-layout-owner-start-fixture'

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
