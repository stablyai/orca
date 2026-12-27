import { query } from '@anthropic-ai/claude-agent-sdk'
import { expect, it } from 'vitest'
import { mailRejectionRetry } from '../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { AgentSessionAcquisitionExitProvenError } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import { structuredAgentSessionStartRefused } from '../../native-chat/agent-session-wire/startup/structured-agent-session-agent-start'
import { ProviderRelayFrontMovedError } from '../../provider-relay/provider-relay-front-pins'
import { ClaudeRelaySpawnStandIn } from '../relay/claude-relay-spawn-stand-in'
import { claudeAcquireFailure } from './claude-startup-failure'

/** Fails a launch under the real SDK, which tags the launch's own error, and settles its send. */
async function settledSend(error: Error) {
  const child = new ClaudeRelaySpawnStandIn()
  const session = query({
    prompt: (async function* () {})(),
    options: { pathToClaudeCodeExecutable: '/unused/claude', spawnClaudeCodeProcess: () => child }
  })
  child.fail(error)
  await expect(session.next()).rejects.toBeInstanceOf(Error)
  expect(error).toHaveProperty('errorClass')

  const outcome = structuredAgentSessionStartRefused(
    { code: 'agent_session_operation_invalid', message: 'refused' },
    claudeAcquireFailure(new AgentSessionAcquisitionExitProvenError(error)),
    { aborted: false, expired: false }
  )
  const rejection = outcome.ok ? undefined : outcome.failure
  return {
    kind: rejection?.kind,
    replayed: !outcome.ok && outcome.retry,
    mail: mailRejectionRetry({ dispatchState: 'rejected', reason: null, rejection })
  }
}

it('keeps a launch Orca refused before any agent ran open to later mail, without replaying it', async () => {
  expect(await settledSend(new ProviderRelayFrontMovedError('chat'))).toEqual({
    kind: 'startFailed',
    replayed: false,
    mail: { retryable: true }
  })
})

it('still holds mail after a launch that cannot succeed', async () => {
  expect(await settledSend(new Error('spawn failed'))).toEqual({
    kind: 'startFailed',
    replayed: false,
    mail: { retryable: false }
  })
})
