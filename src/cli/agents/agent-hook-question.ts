import { createInterface } from 'node:readline'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { AGENT_HOOK_CONSENT_ACTIVE } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  formatAgentHookQuestion,
  isAgentHookQuestionChoice,
  parseAgentHookQuestionChoice,
  type AgentHookQuestion,
  type AgentHookQuestionChoice
} from '../../shared/agent-hook-listener/configuration/agent-hook-question'

const ANSWER_TIMEOUT_MS = 30_000

type OpenQuestion = Extract<AgentHookQuestion, { ask: true }>

type AgentHookQuestionResult =
  | { ask: false }
  | (OpenQuestion & { answerCommands: Record<AgentHookQuestionChoice, string> })
  | { ask: false; answered: AgentHookQuestionChoice; statuses: AgentHookInstallStatus[] }

/** No question when Orca is not running, is an older build, or this profile is not asked first. */
async function readQuestion(client: RuntimeClient, agent: string): Promise<AgentHookQuestion> {
  if (!(await client.getOfflineRuntimeAdmission()).reachable) {
    return { ask: false }
  }
  try {
    return (await client.call<AgentHookQuestion>('agentHooks.question', { agent })).result
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      return { ask: false }
    }
    throw error
  }
}

async function sendAnswer(
  client: RuntimeClient,
  agent: string,
  choice: AgentHookQuestionChoice
): Promise<AgentHookInstallStatus[]> {
  const response = await client.call<{ statuses: AgentHookInstallStatus[] }>(
    'agentHooks.answer',
    { agent, choice },
    { timeoutMs: 60_000 }
  )
  return response.result.statuses
}

function answerCommands(agent: string): Record<AgentHookQuestionChoice, string> {
  const command = (choice: AgentHookQuestionChoice): string =>
    `orca agent hooks answer --agent ${agent} --choice ${choice}`
  return {
    install: command('install'),
    'install-all': command('install-all'),
    'not-now': command('not-now'),
    'dont-ask-again': command('dont-ask-again')
  }
}

/** One line from the person at the terminal; end of input, Ctrl-C and silence all mean Not now. */
function askAtTerminal(question: OpenQuestion): Promise<AgentHookQuestionChoice> {
  return new Promise((resolve) => {
    const reader = createInterface({ input: process.stdin, output: process.stderr })
    const finish = (choice: AgentHookQuestionChoice): void => {
      clearTimeout(timer)
      // Resolve first: closing fires the end-of-input fallback below.
      resolve(choice)
      reader.close()
    }
    const timer = setTimeout(() => finish('not-now'), ANSWER_TIMEOUT_MS)
    reader.once('close', () => resolve('not-now'))
    reader.question(`${formatAgentHookQuestion(question)}\nChoose 1-4 [3]: `, (line) =>
      finish(parseAgentHookQuestionChoice(line))
    )
  })
}

function formatResult(result: AgentHookQuestionResult): string {
  if ('answered' in result) {
    const installed = result.statuses
      .filter((status) => status.state === 'installed')
      .map((status) => status.agent)
    return installed.length > 0
      ? `Hooks installed for ${installed.join(', ')}.`
      : 'No hooks were installed.'
  }
  if (!result.ask) {
    return 'Orca has no hook question for this agent.'
  }
  // An agent driving the CLI relays this to its user and runs the command for their answer.
  return [
    formatAgentHookQuestion(result),
    'Ask the user, then run the command for their choice:',
    ...Object.values(result.answerCommands).map((command) => `  ${command}`)
  ].join('\n')
}

/** After a local launch: tells the person, or the agent driving the CLI, that a question is waiting. */
export async function printAgentHookQuestionAfterLaunch(
  client: RuntimeClient,
  agent: string
): Promise<void> {
  if (!AGENT_HOOK_CONSENT_ACTIVE || client.isRemote) {
    return
  }
  try {
    const question = await readQuestion(client, agent)
    if (question.ask) {
      // stderr only: the launch result on stdout stays what scripts already parse.
      process.stderr.write(
        `\n${formatResult({ ...question, answerCommands: answerCommands(agent) })}\n`
      )
    }
  } catch {
    // The agent already started; a missing notice must not fail the launch.
  }
}

function rejectRemoteHookQuestion(flags: ReadonlyMap<string, string | boolean>): void {
  rejectRemoteSelectionFlags(
    flags,
    'agent hooks; run this command on the machine whose hooks you want to manage.'
  )
}

export const AGENT_HOOK_QUESTION_HANDLERS: Record<string, CommandHandler> = {
  'agent hooks question': async ({ client, json, flags }) => {
    rejectRemoteHookQuestion(flags)
    const agent = getRequiredStringFlag(flags, 'agent')
    const question = await readQuestion(client, agent)
    let result: AgentHookQuestionResult = question.ask
      ? { ...question, answerCommands: answerCommands(agent) }
      : question
    // Only a person at a terminal is asked; scripts, pipes, CI and agents get the question as output.
    if (question.ask && !json && process.stdin.isTTY && process.stderr.isTTY) {
      const answered = await askAtTerminal(question)
      result = { ask: false, answered, statuses: await sendAnswer(client, agent, answered) }
    }
    printResult(
      { id: 'local', ok: true, result, _meta: { runtimeId: 'local' } },
      json,
      formatResult
    )
  },
  'agent hooks answer': async ({ client, json, flags }) => {
    rejectRemoteHookQuestion(flags)
    const agent = getRequiredStringFlag(flags, 'agent')
    const choice = getRequiredStringFlag(flags, 'choice')
    if (!isAgentHookQuestionChoice(choice)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--choice must be install, install-all, not-now or dont-ask-again.'
      )
    }
    if (!(await client.getOfflineRuntimeAdmission()).reachable) {
      throw new RuntimeClientError(
        'runtime_error',
        'Start Orca before answering its hook question.'
      )
    }
    const result: AgentHookQuestionResult = {
      ask: false,
      answered: choice,
      statuses: await sendAnswer(client, agent, choice)
    }
    printResult(
      { id: 'local', ok: true, result, _meta: { runtimeId: 'local' } },
      json,
      formatResult
    )
  }
}
