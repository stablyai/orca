import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { connectorFailureSentence } from '../../shared/connectors/connector-failure-copy'
import { connectorFailure } from './external-conversation-failure'

it("points a bot's unavailable Claude account to its sign-in, not to setting Claude up", () => {
  const failure = connectorFailure(agentSessionFailureFact('claudeBotAccountUnavailable'), 'claude')
  expect(failure.category).toBe('signed_out')
  // Signed out or removed, the owner's next step is signing that account in again.
  expect(connectorFailureSentence(failure, { botName: 'Helper', platform: 'darwin' }, 0)).toBe(
    'Helper can’t use Claude until the bot’s owner signs in again.'
  )
})

it('still reports a missing account folder as Claude not being set up', () => {
  const failure = connectorFailure(agentSessionFailureFact('claudeAccountFolderMissing'), 'claude')
  expect(failure.category).toBe('not_set_up')
})
