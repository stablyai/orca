// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { StructuredAgentSessionCreateRefusalError } from '../../../../lib/agent-session/launch/structured-agent-session-launch-errors'
import { structuredLaunchFailure } from '../../../../lib/agent-session/launch/structured-agent-session-launch-failure'
import {
  NativeChatHostSetupContext,
  type NativeChatHostSetup
} from '../../host-access/native-chat-host-setup'
import { NativeChatSetupButton } from '../../host-access/NativeChatSetupButton'
import { nativeChatSignInNoticeView } from '../../host-access/native-chat-sign-in-notice'
import { NativeChatTranscriptSignInNotice } from '../../host-access/NativeChatSignInRow'
import { structuredSessionNotices } from './native-chat-structured-session-notices'

const setup: NativeChatHostSetup = {
  signIn: {
    signedIn: false,
    signingIn: false,
    loginCommand: 'codebuddy',
    signIn: () => {}
  },
  install: null
}

// The host words its refusal from the same facts and sends that sentence as the message.
function launchNotice(account?: 'bundled') {
  const code = 'agent_session_operation_invalid'
  const facts = account ? { account } : {}
  const { reason: words } = agentSessionFailureWords(
    agentSessionFailureFact('notSignedIn', facts),
    {
      agentName: 'CodeBuddy',
      surface: 'rejection'
    }
  )
  const failure = structuredLaunchFailure(
    new StructuredAgentSessionCreateRefusalError(words, code, {
      code,
      details: { reason: 'notSignedIn', ...facts }
    })
  )
  return structuredSessionNotices({
    launch: { lifecycle: 'failed', failure: failure ?? null, retry: () => {} },
    agentLabel: 'CodeBuddy',
    sessionError: null,
    composerError: null,
    setup
  })[0]
}

// A bundled CLI has no terminal sign-in, so a Sign in button would dead-end.
describe('CodeBuddy sign-in notice', () => {
  afterEach(cleanup)

  it("offers no Sign in on a bundled CLI's transcript row", () => {
    const button = <NativeChatSetupButton failureKind="notSignedIn" rowId="row-1" />
    const signIn = () => screen.queryByRole('button', { name: 'Sign in' })
    // The same button does offer it from the chat's own setup.
    render(<NativeChatHostSetupContext value={setup}>{button}</NativeChatHostSetupContext>)
    expect(signIn()).not.toBeNull()
    cleanup()

    render(
      <NativeChatHostSetupContext value={setup}>
        <NativeChatTranscriptSignInNotice
          agentName="CodeBuddy"
          account="bundled"
          fallback={() => button}
        />
      </NativeChatHostSetupContext>
    )

    expect(signIn()).toBeNull()
  })

  it('sends a bundled CLI to the WorkBuddy app and offers Retry', () => {
    expect(
      nativeChatSignInNoticeView({
        kind: 'notSignedIn',
        agent: 'codebuddy',
        account: 'bundled',
        setup
      })
    ).toBeNull()

    const notice = launchNotice('bundled')

    expect(notice?.signIn).toBeUndefined()
    expect(notice?.text).toContain('Sign in through the WorkBuddy app')
    expect(notice?.action?.label).toBe('Retry')
  })

  it('keeps Sign in and the /login step for a standalone CLI', () => {
    const notice = launchNotice()

    expect(notice?.signIn?.button?.label).toBe('Sign in')
    expect(notice?.signIn?.steps).toContain('/login')
  })
})
