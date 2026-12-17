import { agentSessionSignInCopyId } from './agent-session-availability'
import type { AgentSessionFailureFact } from './agent-session-failure'
import { parseAgentJournalItemKey } from '../journal/agent-session-journal-item-key'
import {
  TUI_AGENT_DISPLAY_NAMES,
  tuiAgentDisplayName
} from '../../agent-launch/catalog/tui-agent-display-names'
import {
  sayAgentSessionFailureEnglish,
  type AgentSessionFailureSay
} from './agent-session-failure-copy'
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

// Provider rows name their agent in the journal key. Startup and rejected sends can have only host words.
export function recordedSignInAgentName(
  text: string | null,
  fact: AgentSessionFailureFact | undefined,
  itemId?: string
): string | undefined {
  if (fact?.kind !== 'notSignedIn') {
    return undefined
  }
  const id = itemId ? parseAgentJournalItemKey(itemId) : null
  if (id && id.provider !== 'orca') {
    return tuiAgentDisplayName(id.provider === 'legacy' ? id.agent : id.provider) ?? undefined
  }
  if (!text) {
    return undefined
  }
  return Object.values(TUI_AGENT_DISPLAY_NAMES).find((agentName) => {
    if (!text.includes(agentName)) {
      return false
    }
    const say = sayAgentSessionFailureEnglish
    return (
      text === notSignedInSentence({ agentName }, fact, say) ||
      text === notSignedInSentence({ agentName }, fact, say, 'rejection') ||
      text === notSignedInSentence({ agentName, command: 'compact' }, fact, say) ||
      text === notSignedInSentence({ agentName, command: 'clear' }, fact, say)
    )
  })
}

export function previousSignInAgentName(
  text: string | null,
  fact: AgentSessionFailureFact | undefined,
  currentName: string | undefined,
  itemId?: string
): string | undefined {
  const recorded = recordedSignInAgentName(text, fact, itemId)
  return recorded === currentName ? undefined : recorded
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
