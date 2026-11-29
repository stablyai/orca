// Words for starts the user's own launch settings refused: saved Arguments, or a custom Command.
import type { AgentSessionFailureFact } from './agent-session-failure'
import type { AgentSessionFailureSay } from './agent-session-failure-copy'
import type { AgentSessionArgumentProblem } from './agent-session-argument-problem'
import type { AgentSessionFailureWordsContext } from './agent-session-failure-words'

const PROBLEM_COPY = {
  unsupportedOption: 'argumentsUnsupportedOption',
  missingValue: 'argumentsMissingValue',
  multipleValues: 'argumentsMultipleValues',
  positionalPrompt: 'argumentsPositionalPrompt'
} as const

/** What is wrong with the saved Arguments, and where to edit them. */
export function argumentProblemSentences(
  problem: AgentSessionArgumentProblem,
  say: AgentSessionFailureSay
): string[] {
  return [say(PROBLEM_COPY[problem.problem], { option: problem.option }), say('editSavedArguments')]
}

/** A custom Command in Settings → Agents that stopped before the agent started, named when known.
 *  With `hostName`, the Settings it names are that host's, where the reset applies. */
export function commandExitedSentence(
  { agentName, hostName }: AgentSessionFailureWordsContext,
  fact: AgentSessionFailureFact,
  _surface: unknown,
  say: AgentSessionFailureSay
): string {
  const agent = agentName ?? say('theAgent')
  const values = { agent, ...(fact.agentCommand ? { detail: fact.agentCommand } : {}) }
  if (hostName) {
    return say(fact.agentCommand ? 'agentCommandExitedNamedOnHost' : 'agentCommandExitedOnHost', {
      ...values,
      host: hostName
    })
  }
  return say(fact.agentCommand ? 'agentCommandExitedNamed' : 'agentCommandExited', values)
}
