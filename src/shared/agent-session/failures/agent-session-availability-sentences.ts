import { agentSessionSignInCopyId } from './agent-session-availability'
import type { AgentSessionFailureFact } from './agent-session-failure'
import type { AgentSessionFailureSay } from './agent-session-failure-copy'
import type {
  AgentSessionFailureWordsContext,
  AgentSessionFailureSurface
} from './agent-session-failure-words'
import { isDoubaoSharedServiceStartFailure } from '../../agent-launch/startup/doubao-shared-service-failure'
import { joinSentences } from '../../text/sentence-joining'
import { agentSessionSetupFor } from '../lifecycle/launch/agent-session-setup-commands'

const SENTENCE_END = /[.!?\u3002\uFF01\uFF1F][\p{Pe}\p{Pf}"']*\s*$/u

// The sentences for a start no account or CLI on this host can make: also the chat's notice.

function agent(say: AgentSessionFailureSay, { agentName }: AgentSessionFailureWordsContext) {
  return { agent: agentName ?? say('theAgent') }
}

export function notSignedInSentence(
  context: AgentSessionFailureWordsContext,
  fact: AgentSessionFailureFact,
  say: AgentSessionFailureSay,
  surface: AgentSessionFailureSurface = 'row'
): string {
  const signIn = agentSessionSetupFor(context.agentName ?? context.provider)
  const copy = say(signIn ? agentSessionSignInCopyId(signIn.agent, fact.account) : 'notSignedIn', {
    ...agent(say, context),
    loginCommand: signIn?.loginCommand.join(' '),
    slashCommand: signIn && 'slashCommand' in signIn ? signIn.slashCommand : undefined
  })
  const next = context.retryControl
    ? undefined
    : context.command
      ? say('runCommandAgain', { command: context.command })
      : surface === 'rejection' &&
          context.messageSubmitted !== false &&
          signIn?.agent !== 'claude' &&
          signIn?.agent !== 'codex' &&
          signIn?.agent !== 'antigravity'
        ? say(signIn ? 'thenSendAgain' : 'signInThenSend')
        : undefined
  const detail = fact.detail?.audience === 'person' ? fact.detail.text : undefined
  const detailSentence =
    detail && next && !SENTENCE_END.test(detail) ? `${detail.trimEnd()}.` : detail
  return joinSentences(
    [copy, detailSentence, next].filter((sentence): sentence is string => sentence !== undefined)
  )
}

/** The next step after a start or restart that failed: the command, or the message, again. */
export function startRetry(
  say: AgentSessionFailureSay,
  { command, retryControl, messageSubmitted }: AgentSessionFailureWordsContext,
  sendAgain: 'sendToTryAgain' | 'sendAgainToTryOnceMore' = 'sendToTryAgain'
): string[] {
  if (retryControl) {
    return []
  }
  return [
    command
      ? say('runCommandAgain', { command })
      : say(messageSubmitted === false ? 'sendToTryAgain' : sendAgain)
  ]
}

export function providerStartFailedSentence(
  context: AgentSessionFailureWordsContext,
  fact: AgentSessionFailureFact,
  _surface: AgentSessionFailureSurface,
  say: AgentSessionFailureSay
): string {
  return joinSentences(
    isDoubaoSharedServiceStartFailure(context.agentName, fact.detail?.text)
      ? [say('doubaoSharedServiceUnavailable')]
      : [say('providerStartFailed', agent(say, context)), ...startRetry(say, context)]
  )
}

/** A command the start was for is still run again once the CLI is installed. */
export function cliMissingSentence(
  context: AgentSessionFailureWordsContext,
  say: AgentSessionFailureSay
): string {
  return joinSentences([
    context.wslDistro
      ? say('cliMissingInWslDistro', { ...agent(say, context), distro: context.wslDistro })
      : say('cliMissing', agent(say, context)),
    ...(context.command && !context.retryControl
      ? [say('runCommandAgain', { command: context.command })]
      : [])
  ])
}
