import { createInterface } from 'node:readline'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import { isLocalEnvironmentSelector } from '../hosts/local-environment-selector'
import {
  answerHookQuestions,
  formatGroupedHookQuestion,
  formatHookAnswerReports,
  HOOK_QUESTION_OPEN_EXIT_CODE,
  hookQuestionHostSelector,
  parseHostWideChoice,
  readHookQuestions,
  type HookQuestionHost
} from './agent-hook-host-question'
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

/** What a script or a driving agent receives: the question with the command for each choice. */
export function agentHookQuestionResult(
  question: AgentHookQuestion,
  agent: string
): AgentHookQuestionResult {
  return question.ask ? { ...question, answerCommands: answerCommands(agent) } : question
}

/** One line from the person at the terminal; end of input, Ctrl-C and silence all mean Not now. */
function askAtTerminal(
  questionText: string,
  parse: (line: string) => AgentHookQuestionChoice = parseAgentHookQuestionChoice,
  choiceCount = 4
): Promise<AgentHookQuestionChoice> {
  return new Promise((resolve) => {
    const reader = createInterface({ input: process.stdin, output: process.stderr })
    let answer: AgentHookQuestionChoice = 'not-now'
    const finish = (choice: AgentHookQuestionChoice): void => {
      answer = choice
      reader.close()
    }
    const timer = setTimeout(() => finish('not-now'), ANSWER_TIMEOUT_MS)
    // Every ending closes the reader, so the timer never keeps the command alive.
    reader.once('close', () => {
      clearTimeout(timer)
      resolve(answer)
    })
    // Not now is always the last-but-one choice, and the default.
    reader.question(`${questionText}\nChoose 1-${choiceCount} [${choiceCount - 1}]: `, (line) =>
      finish(parse(line))
    )
  })
}

export function formatAgentHookQuestionResult(result: AgentHookQuestionResult): string {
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

/** Only a person at a terminal is asked; scripts, pipes, CI and agents get the question as output. */
function isAtTerminal(): boolean {
  return Boolean(
    process.env.CI === undefined &&
    process.stdin.isTTY &&
    process.stdout.isTTY &&
    process.stderr.isTTY
  )
}

function requireChoice(flags: Map<string, string | boolean>): AgentHookQuestionChoice {
  const choice = getRequiredStringFlag(flags, 'choice')
  if (!isAgentHookQuestionChoice(choice)) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--choice must be install, install-all, not-now or dont-ask-again.'
    )
  }
  return choice
}

const wantsAllHosts = (flags: ReadonlyMap<string, string | boolean>): boolean => {
  const hosts = flags.get('hosts')
  if (hosts !== undefined && hosts !== 'all') {
    throw new RuntimeClientError('invalid_argument', '--hosts takes one value: all.')
  }
  return hosts === 'all'
}

/**
 * The hosts a host-wide question or answer covers: this computer, one paired server named with
 * --environment, or with `--hosts all` this computer and every paired server. `agent hooks` commands
 * always get this computer's own connection, so a paired server's is opened here.
 */
export async function hookQuestionHosts(
  client: RuntimeClient,
  flags: ReadonlyMap<string, string | boolean>
): Promise<{ hosts: HookQuestionHost[]; scope: string }> {
  if (flags.has('pairing-code')) {
    // A pairing code cannot be printed back, so no answer command could name this server.
    throw new RuntimeClientError(
      'invalid_argument',
      'Save the server first with `orca environment add`, then name it with --environment.'
    )
  }
  const environment = flags.get('environment')
  const allHosts = wantsAllHosts(flags)
  if (environment !== undefined && allHosts) {
    throw new RuntimeClientError('invalid_argument', 'Use either --environment or `--hosts all`.')
  }
  const named =
    typeof environment === 'string' && !isLocalEnvironmentSelector(environment) ? environment : null
  const thisComputer: HookQuestionHost = {
    name: 'this computer',
    selector: hookQuestionHostSelector(null),
    client
  }
  if (!allHosts && !named) {
    return { hosts: [thisComputer], scope: thisComputer.selector }
  }
  const { RuntimeClient: PairedClient } = await import('../runtime/client.js')
  const paired = (name: string, sweep: boolean): HookQuestionHost => ({
    name,
    selector: hookQuestionHostSelector(name),
    client: new PairedClient(client.userDataPath, 60_000, null, name),
    ...(sweep ? { sweep: true as const } : {})
  })
  if (named) {
    const host = paired(named, false)
    return { hosts: [host], scope: host.selector }
  }
  const { listEnvironments } =
    await import('../../shared/remote-runtime/host-store/runtime-environment-store.js')
  const servers = (await listEnvironments(client.userDataPath)).map(({ name }) =>
    paired(name, true)
  )
  return { hosts: [thisComputer, ...servers], scope: '--hosts all' }
}

function rejectRemoteHookQuestion(flags: ReadonlyMap<string, string | boolean>): void {
  rejectRemoteSelectionFlags(
    flags,
    'agent hooks; run this command on the machine whose hooks you want to manage.'
  )
}

export const AGENT_HOOK_QUESTION_HANDLERS: Record<string, CommandHandler> = {
  'agent hooks question': async ({ client, json, flags }) => {
    // Without --agent the question is the host's own, for all its agents; that form reaches other hosts.
    if (!flags.has('agent')) {
      const { hosts, scope } = await hookQuestionHosts(client, flags)
      const question = await readHookQuestions(hosts, scope)
      if (question.open && !json && isAtTerminal()) {
        const choice = await askAtTerminal(
          formatGroupedHookQuestion({ ...question, answerCommands: {} }),
          parseHostWideChoice,
          question.choices.length
        )
        // Only the hosts and questions just shown.
        const reports = await answerHookQuestions(
          hosts.filter((host) => question.hosts.some((open) => open.name === host.name)),
          { choice },
          question.hosts.map((open) => open.id)
        )
        console.log(formatHookAnswerReports(reports))
        return
      }
      printResult(
        { id: 'local', ok: true, result: question, _meta: { runtimeId: 'local' } },
        json,
        formatGroupedHookQuestion
      )
      if (question.open) {
        process.exitCode = HOOK_QUESTION_OPEN_EXIT_CODE
      }
      return
    }
    rejectRemoteHookQuestion(flags)
    const agent = getRequiredStringFlag(flags, 'agent')
    const question = await readQuestion(client, agent)
    let result = agentHookQuestionResult(question, agent)
    if (question.ask && !json && isAtTerminal()) {
      const answered = await askAtTerminal(formatAgentHookQuestion(question))
      result = { ask: false, answered, statuses: await sendAnswer(client, agent, answered) }
    }
    printResult(
      { id: 'local', ok: true, result, _meta: { runtimeId: 'local' } },
      json,
      formatAgentHookQuestionResult
    )
  },
  'agent hooks answer': async ({ client, json, flags }) => {
    // The host's own question: every agent it asks about, or one of them, on this or another host.
    if (
      !flags.has('agent') ||
      flags.has('hosts') ||
      flags.has('question') ||
      flags.has('environment')
    ) {
      const choice = requireChoice(flags)
      const agent = flags.get('agent')
      const question = flags.get('question')
      if (choice === 'install' && typeof agent !== 'string') {
        throw new RuntimeClientError('invalid_argument', '--choice install needs --agent <id>.')
      }
      if (question !== undefined && (typeof question !== 'string' || question.length === 0)) {
        throw new RuntimeClientError('invalid_argument', '--question needs the question id.')
      }
      const { hosts } = await hookQuestionHosts(client, flags)
      const reports = await answerHookQuestions(
        hosts,
        { choice, ...(typeof agent === 'string' ? { agent } : {}) },
        typeof question === 'string' ? question.split(',') : undefined
      )
      printResult(
        { id: 'local', ok: true, result: { hosts: reports }, _meta: { runtimeId: 'local' } },
        json,
        (result) => formatHookAnswerReports(result.hosts)
      )
      return
    }
    rejectRemoteHookQuestion(flags)
    const agent = getRequiredStringFlag(flags, 'agent')
    const choice = requireChoice(flags)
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
      formatAgentHookQuestionResult
    )
  }
}
