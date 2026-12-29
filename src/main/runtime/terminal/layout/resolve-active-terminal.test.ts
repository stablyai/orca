import { expect, it } from 'vitest'
import { setupTerminals, WORKTREE_ID } from './orca-runtime-layout-owner-start-fixture'

const worktree = `id:${WORKTREE_ID}`

it('resolves the shown terminal tab when the CLI names no workspace, never as an identity', async () => {
  const { runtime, terminals, showInWindow } = await setupTerminals(2)
  await showInWindow(terminals[1]!.tabId!)

  // `orca terminal send --text ...` run outside every workspace, or on a paired host.
  expect(await runtime.parts.queries.resolveActiveTerminal()).toBe(terminals[1]!.handle)
  await expect(
    runtime.parts.queries.resolveActiveTerminal(undefined, { requireUnambiguous: true })
  ).rejects.toThrow('no_active_terminal')
})

it('still refuses to guess an identity among several terminals', async () => {
  const { runtime, terminals, showInWindow } = await setupTerminals(2)
  await showInWindow(terminals[1]!.tabId!)

  await expect(
    runtime.parts.queries.resolveActiveTerminal(worktree, { requireUnambiguous: true })
  ).rejects.toThrow('no_active_terminal')
})
