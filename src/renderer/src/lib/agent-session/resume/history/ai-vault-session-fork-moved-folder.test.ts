import { expect, it } from 'vitest'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultSessionAt } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { prepareAiVaultSessionForFork } from './ai-vault-session-resume-preparation'

const moved = [{ path: '/work/moved', priorWorktreeIds: ['r1::/work/proj'] }]

const row = (
  agent: AiVaultSession['agent'],
  executionHostId: 'local' | 'runtime:other'
): AiVaultSession => ({ ...aiVaultSessionAt('/work/proj/sub'), agent, executionHostId })

it.each(['claude', 'opencode'] as const)(
  'forks a local %s row in the moved folder',
  async (agent) => {
    const { session } = await prepareAiVaultSessionForFork(row(agent, 'local'), async () => ({
      useRealCodexHome: false,
      movedProjectFolders: moved,
      ...(agent === 'opencode' ? { forkedSession: { agent, sessionId: 's2' } } : {})
    }))
    expect(session.cwd).toBe('/work/moved/sub')
  }
)

it('leaves a paired-host row to that host, without asking it', async () => {
  const { session } = await prepareAiVaultSessionForFork(row('claude', 'runtime:other'), () => {
    throw new Error('older hosts must not receive a new request')
  })
  expect(session.cwd).toBe('/work/proj/sub')
})
