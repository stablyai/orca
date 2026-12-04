/** The one question a new profile is asked, in the same words on the desktop, in a terminal and to an agent driving the CLI. */
export const AGENT_HOOK_QUESTION_TITLE = 'Orca works best with hooks'

export const AGENT_HOOK_QUESTION_BODY =
  'Hooks enable detailed status updates and notifications for agent CLIs running in Orca’s terminals. ' +
  'Orca’s chat UI works without these hooks.'

export const AGENT_HOOK_QUESTION_CHOICES = [
  { id: 'install', label: 'Install hooks' },
  { id: 'install-all', label: 'Install for all my agents' },
  { id: 'not-now', label: 'Not now' },
  { id: 'dont-ask-again', label: 'Don’t ask again' }
] as const

export type AgentHookQuestionChoice = (typeof AGENT_HOOK_QUESTION_CHOICES)[number]['id']

export type AgentHookQuestion =
  | { ask: false }
  | {
      ask: true
      agent: string
      title: string
      body: string
      /** The file Orca would change, home shortened to `~`; empty when unknown. */
      configPath: string
      choices: typeof AGENT_HOOK_QUESTION_CHOICES
    }

/** Published only by a host that can be asked, so a client that does not see it shows nothing. */
export const AGENT_HOOK_QUESTION_RUNTIME_CAPABILITY = 'agent-hooks.question.v1' as const

/** The one question a host that is new to Orca holds for all its agents, until someone answers. */
export type AgentHookOpenQuestion =
  | { open: false }
  | {
      open: true
      /** Changes when the question does, so an answer can name the question its person saw. */
      id: string
      agents: string[]
      title: string
      body: string
      choices: typeof AGENT_HOOK_QUESTION_CHOICES
    }

/** `answered`: this answer was taken. Any other outcome changed nothing on the host. */
export type AgentHookAnswerOutcome =
  | 'answered'
  | 'already-answered'
  | 'question-changed'
  | 'not-asked'

export function isAgentHookQuestionChoice(value: unknown): value is AgentHookQuestionChoice {
  return AGENT_HOOK_QUESTION_CHOICES.some((choice) => choice.id === value)
}

/** A typed number or id; anything else, including an empty line, is Not now and never installs. */
export function parseAgentHookQuestionChoice(input: string): AgentHookQuestionChoice {
  const answer = input.trim().toLowerCase()
  const numbered = AGENT_HOOK_QUESTION_CHOICES[Number(answer) - 1]
  if (/^[1-9]$/.test(answer) && numbered) {
    return numbered.id
  }
  return isAgentHookQuestionChoice(answer) ? answer : 'not-now'
}

/** What a terminal shows, and what an agent driving the CLI relays to its user word for word. */
export function formatAgentHookQuestion(
  question: Extract<AgentHookQuestion, { ask: true }>
): string {
  return [
    question.title,
    question.body,
    question.configPath
      ? `Orca adds hooks to ${question.configPath} for ${question.agent}.`
      : `Orca adds hooks to the settings file of ${question.agent}.`,
    ...question.choices.map((choice, index) => `  ${index + 1}. ${choice.label} (${choice.id})`)
  ].join('\n')
}
