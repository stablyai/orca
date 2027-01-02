import { expect, it } from 'vitest'
import { ClaimedAgentPtyOwnerRegistry } from './claimed-agent-pty-owner'

it('adopts the replacement when a late liveness check reports the previous owner exited', async () => {
  const owners = new ClaimedAgentPtyOwnerRegistry()
  const request = {
    claim: {
      digestVersion: 1,
      keyId: 'key',
      identityDigest: 'a'.repeat(43),
      worktreeScopeDigest: 'b'.repeat(43),
      agent: 'codex'
    },
    surface: { worktreeId: 'worktree', tabId: 'tab', leafId: 'leaf', terminalHandle: 'handle' }
  } as const
  await owners.ensure({ ...request, spawn: async () => ({ ptyId: 'old' }) })

  const probe = Promise.withResolvers<boolean>()
  const delayed = owners.ensure({
    ...request,
    isLive: (owner) => (owner.ptyId === 'old' ? probe.promise : true),
    spawn: async () => ({ ptyId: 'duplicate' })
  })
  owners.release('old')
  await owners.ensure({ ...request, spawn: async () => ({ ptyId: 'replacement' }) })
  probe.resolve(false)

  expect(await delayed).toMatchObject({ disposition: 'adopted', owner: { ptyId: 'replacement' } })
})
