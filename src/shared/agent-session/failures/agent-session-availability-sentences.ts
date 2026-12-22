import { agentSessionSignInCopyId } from './agent-session-availability'
import type { AgentSessionFailureFact } from './agent-session-failure'
import {
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureSay
} from './agent-session-failure-copy'
import { TUI_AGENT_DISPLAY_NAMES } from '../../agent-launch/catalog/tui-agent-display-names'
import type {
  AgentSessionFailureWordsContext,
  AgentSessionFailureSurface
} from './agent-session-failure-words'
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

const NOT_SIGNED_IN_ACCOUNTS = [undefined, 'managed', 'system'] as const
const NOT_SIGNED_IN_STANDARDS = Object.entries(TUI_AGENT_DISPLAY_NAMES).flatMap(([, agentName]) =>
  NOT_SIGNED_IN_ACCOUNTS.map((account) => ({
    agentName,
    sentence: notSignedInSentence(
      { agentName },
      { kind: 'notSignedIn', ...(account ? { account } : {}) },
      sayAgentSessionFailureEnglish,
      'row'
    )
  }))
)

/** The catalog agent whose standard not-signed-in wording `text` carries, if any. */
export function agentSessionNotSignedInHostAgentName(text: string): string | undefined {
  const words = text.trim()
  if (!words) {
    return undefined
  }
  return NOT_SIGNED_IN_STANDARDS.find(({ sentence }) => words.startsWith(sentence))?.agentName
}
