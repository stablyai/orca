import { expect, it } from 'vitest'
import { recordFreshLaunch, type PtyLaunchFacts } from '../../terminal/launch/launch-evidence'
import { frameAgentStatus } from './frame-agent-status'

it('a different agent in the pane cannot tell paired clients to retire a saved conversation', () => {
  const pty: PtyLaunchFacts = { incarnationId: 'i' }
  recordFreshLaunch(pty, {
    agent: 'claude',
    token: 'B',
    config: { agentArgs: '--new', agentEnv: {} }
  })
  const frame = frameAgentStatus(
    {
      paneKey: 'p',
      state: 'working',
      prompt: 'p',
      updatedAt: 5,
      stateStartedAt: 5,
      stateHistory: [],
      agentType: 'copilot',
      providerSession: { key: 'session_id', id: 'old' }
    },
    'w',
    pty
  )
  expect(frame.launchAttested).toBeUndefined()
})
