import { expect, it } from 'vitest'
import { createPtyRecord } from '../../../agent-senders/agent-sender-associations-test-fixture'
import { recordFreshLaunch } from '../../../terminal/launch/launch-evidence'
import { WorkerTerminalProviderSession } from './worker-terminal-provider-session'

it('after reconnect a worker keeps the selected conversation without a different launch’s permissions', () => {
  const pty = createPtyRecord('pty', 'worktree', 'i')
  recordFreshLaunch(pty, {
    agent: 'copilot',
    token: 'B',
    config: { agentArgs: '--allow-all-tools', agentEnv: {} }
  })
  const worker = new WorkerTerminalProviderSession({
    getPaneKey: () => 'p',
    getProcessIncarnation: () => 'i',
    getPtyId: () => 'pty',
    getPty: () => pty,
    getWslDistro: () => undefined,
    getPaneStatuses: () => [
      {
        paneKey: 'p',
        connectionId: null,
        agentType: 'copilot',
        launchToken: 'A',
        providerSession: { key: 'session_id', id: 'old' },
        state: 'working',
        prompt: 'p',
        receivedAt: 5,
        stateStartedAt: 5
      }
    ]
  })
  const selected = worker.getExact('h', 1)
  expect(selected?.providerSession.id).toBe('old')
  expect(selected?.launchConfig).toBeUndefined()
})
