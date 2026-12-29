import { expect, it } from 'vitest'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../../../../terminal/layout/orca-runtime-layout-owner-start-fixture'
import { reopenWorkerTerminal } from './worker-follow-up-placement'
import { parseStartOptions } from './worker-earlier-work'

it('starts a fresh follow-up of a copy worker as that copy, and a plain worker as its agent', () => {
  const copy = JSON.stringify({ agent: 'claude', agentCopy: 'claude.quick' })
  expect(parseStartOptions(copy).agent).toBe('claude.quick')
  expect(parseStartOptions(JSON.stringify({ agent: 'claude' })).agent).toBe('claude')
})

it('refuses to replace a copy worker with the base agent after a host mismatch', async () => {
  const { runtime } = setupLayoutOwnerRuntime()
  const reopen = (agentCopy?: string) =>
    reopenWorkerTerminal(
      runtime.parts.mobileTerminals,
      WORKTREE_ID,
      {
        agent: 'claude',
        providerSession: { key: 'session_id', id: 'chat-a' },
        captureHostId: 'ssh:other',
        launchConfig: { agentCopy, agentArgs: '--verbose', agentEnv: {} }
      },
      'dispatch'
    )
  await expect(reopen('claude.gateway')).rejects.toThrow('claude.gateway')
  await expect(reopen()).resolves.toBeNull()
})
