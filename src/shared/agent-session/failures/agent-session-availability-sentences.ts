import { agentSessionSignInCopyId } from './agent-session-availability'
import type { AgentSessionFailureFact } from './agent-session-failure'
import type { AgentSessionFailureSay } from './agent-session-failure-copy'
import type {
  AgentSessionFailureWordsContext,
  AgentSessionFailureSurface
} from './agent-session-failure-words'
import { joinSentences } from '../../text/sentence-joining'
import { tuiAgentDisplayName } from '../../agent-launch/catalog/tui-agent-display-names'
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
  if (fact.keptAccount === 'signed_out') {
    return say('keptSignIn', { host: context.hostName ?? 'the computer running this chat' })
  }
  const recordedAgent = fact.agent
  const agentName = recordedAgent
    ? (tuiAgentDisplayName(recordedAgent) ?? recordedAgent)
    : context.agentName
  const signIn = agentSessionSetupFor(recordedAgent ?? context.agentName ?? context.provider)
  const copy = say(signIn ? agentSessionSignInCopyId(signIn.agent, fact.account) : 'notSignedIn', {
    agent: agentName ?? say('theAgent'),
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
