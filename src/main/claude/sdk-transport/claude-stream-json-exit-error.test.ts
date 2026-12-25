import { expect, it } from 'vitest'
import { withObservedProviderExit } from '../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import {
  claudeStartupResultError,
  claudeStreamJsonExitError
} from './claude-stream-json-exit-error'
import { claudeStartFailure } from './claude-startup-failure'
import { agentSessionFailureSentence } from '../../../shared/agent-session/failures/agent-session-failure-words'

const exited = (stderr: string) =>
  claudeStartFailure(
    withObservedProviderExit(
      claudeStreamJsonExitError(stderr, { code: 1, signal: null, processless: false })
    )
  )

it('treats Claude refusing to resume a session it runs in the background as final', () => {
  // Claude Code 2.1.334's stderr for `claude --resume <id> -p` while `claude --bg` holds the session.
  const withJob =
    'Error: That session is running in the background (d2d6e544). Run `claude attach d2d6e544` to open it, or `claude stop d2d6e544` first to resume it here. Add --fork-session to branch off a copy instead.\n'
  const withoutJob =
    'Error: That session is running in the background. Run `claude agents` to find it and open it, or stop it there first to resume it here. Add --fork-session to branch off a copy instead.\n'

  for (const stderr of [withJob, withoutJob]) {
    expect(exited(stderr)).toMatchObject({
      retry: 'never',
      fact: { kind: 'claudeBackgroundSessionOwned', detail: { audience: 'log' } }
    })
  }
  expect(exited(`Error: hook output quoted ${withJob}`)).toMatchObject({
    retry: 'safe',
    fact: { kind: 'providerStartFailed' }
  })
})

it('says the next step that fits how the blocked start began', () => {
  const sentence = (context: Parameters<typeof agentSessionFailureSentence>[2]) =>
    agentSessionFailureSentence({ kind: 'claudeBackgroundSessionOwned' }, 'row', context)
  expect(sentence({})).toMatch(/which interrupts its work\. Send your message to try again\.$/)
  expect(sentence({ command: 'compact' })).toMatch(/\. Run \/compact again\.$/)
  expect(sentence({ retryControl: true })).toMatch(/which interrupts its work\.$/)
})

it('classifies typed startup refusals in a startup result string when errors is empty', () => {
  const missing = 'No conversation found with session ID: 12345678-1234-4123-8123-1234567890ab'
  const background =
    'Error: That session is running in the background (d2d6e544). Run `claude stop d2d6e544`.'
  const rootRefusal =
    '--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons'

  expect(claudeStartFailure(claudeStartupResultError({ result: `  ${missing}  ` }))).toMatchObject({
    retry: 'never',
    fact: { kind: 'savedConversationMissing', detail: { audience: 'log', text: missing } }
  })
  expect(
    claudeStartFailure(claudeStartupResultError({ errors: [], result: background }))
  ).toMatchObject({
    retry: 'never',
    fact: { kind: 'claudeBackgroundSessionOwned', detail: { audience: 'log', text: background } }
  })
  expect(claudeStartFailure(claudeStartupResultError({ result: rootRefusal }))).toMatchObject({
    retry: 'never',
    fact: { kind: 'fullAccessAsRoot', detail: { audience: 'log', text: rootRefusal } }
  })
})
