import { expect, it } from 'vitest'
import { brandEphemeralSetupTerminalWorktreeId as brand } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { resolveTerminalHostOwnership } from './terminal-worktree-route'

// An installer that follows the focused server instead installs on the wrong computer.
it('runs a setup terminal on the computer it names, whichever server is focused', () => {
  const state = {
    settings: { activeRuntimeEnvironmentId: 'server-a' },
    runtimeEnvironments: [{ id: 'server-a' }]
  } as unknown as Parameters<typeof resolveTerminalHostOwnership>[0]
  const host = (worktreeId: string) =>
    resolveTerminalHostOwnership(state, worktreeId, 'spawn').runtimeEnvironmentId
  expect(host(brand('install'))).toBe('server-a')
  expect(host(brand('install', null))).toBeNull()
  expect(host(brand('install', 'server b/@1'))).toBe('server b/@1')
})
