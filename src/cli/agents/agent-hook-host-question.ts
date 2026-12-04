import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { MANAGED_AGENT_HOOK_TARGETS } from '../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { AgentHookConsent } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  AGENT_HOOK_QUESTION_BODY,
  AGENT_HOOK_QUESTION_CHOICES,
  AGENT_HOOK_QUESTION_TITLE,
  type AgentHookAnswerOutcome,
  type AgentHookOpenQuestion,
  type AgentHookQuestionChoice
} from '../../shared/agent-hook-listener/configuration/agent-hook-question'

/** Script-gateable: `orca agent hooks question --hosts all` exits with this while a question is open. */
export const HOOK_QUESTION_OPEN_EXIT_CODE = 10

/** One machine that may hold a hook question: this computer, or a server it is paired with. */
export type HookQuestionHost = {
  name: string
  /** What selects this host on the command line; empty for this computer. */
  selector: string
  client: Pick<RuntimeClient, 'call'>
  /** One of many hosts in a sweep: its calls do not count as a use of that server. */
  sweep?: true
}

type HostWideChoice = (typeof AGENT_HOOK_QUESTION_CHOICES)[number]

const HOST_WIDE_CHOICES = AGENT_HOOK_QUESTION_CHOICES.filter((choice) => choice.id !== 'install')

const sweepOptions = (host: HookQuestionHost): { recordUsage?: false } =>
  host.sweep ? { recordUsage: false } : {}

type OpenHost = { name: string; id: string; agents: string[] }

export type GroupedHookQuestion = {
  open: boolean
  hosts: OpenHost[]
  /** Hosts that did not answer; their question, if any, stays open. */
  unreachable: string[]
  title: string
  body: string
  /** Install is left out: it names one agent, and this question is for whole hosts. */
  choices: HostWideChoice[]
  answerCommands: Partial<Record<AgentHookQuestionChoice, string>>
}

export type HookAnswerReport = {
  host: string
  outcome: AgentHookAnswerOutcome | 'no-question' | 'unreachable'
  statuses: AgentHookInstallStatus[]
  stored?: { prompt: 'never' | 'all' | null; consent: AgentHookConsent }
}

type AnswerResult = {
  outcome: AgentHookAnswerOutcome
  statuses: AgentHookInstallStatus[]
  stored?: HookAnswerReport['stored']
}

const NO_HOST_QUESTION = 'There is no hook question to answer on this computer.'

/** Always explicit, so a printed answer command cannot be redirected by an ambient ORCA_ENVIRONMENT. */
export function hookQuestionHostSelector(environment: string | null): string {
  return `--environment ${environment ? quoteCliCommandArgument(environment) : 'local'}`
}

/** An older host has no such call, and a host that was never new refuses: both mean no question. */
function meansNoQuestion(error: unknown): boolean {
  return (
    error instanceof RuntimeClientError &&
    (error.code === 'method_not_found' || error.message.includes(NO_HOST_QUESTION))
  )
}

/**
 * The host asks about every agent it manages; a person only needs the ones installed there. Asked of
 * open hosts only, and a host that cannot say keeps the full list.
 */
export async function installedAmong(
  host: HookQuestionHost,
  asked: readonly string[]
): Promise<string[]> {
  try {
    const { result } = await host.client.call<{ agents: string[] }>(
      'preflight.installedAgents',
      {},
      sweepOptions(host)
    )
    const installed = new Set(result.agents)
    const present = MANAGED_AGENT_HOOK_TARGETS.filter(
      (target) => asked.includes(target.agent) && installed.has(target.tuiAgent)
    ).map((target) => target.agent)
    return present.length > 0 ? present : [...asked]
  } catch {
    return [...asked]
  }
}

/** One question for every host that has one open, so twenty new hosts are asked about once. */
export async function readHookQuestions(
  hosts: readonly HookQuestionHost[],
  scope: string
): Promise<GroupedHookQuestion> {
  const open: OpenHost[] = []
  const unreachable: string[] = []
  await Promise.all(
    hosts.map(async (host) => {
      try {
        const { result } = await host.client.call<AgentHookOpenQuestion>(
          'agentHooks.openQuestion',
          undefined,
          sweepOptions(host)
        )
        if (result.open) {
          open.push({
            name: host.name,
            id: result.id,
            agents: await installedAmong(host, result.agents)
          })
        }
      } catch (error) {
        if (!meansNoQuestion(error)) {
          unreachable.push(host.name)
        }
      }
    })
  )
  const order = new Map(hosts.map((host, index) => [host.name, index]))
  const byHostOrder = (a: string, b: string): number => (order.get(a) ?? 0) - (order.get(b) ?? 0)
  open.sort((a, b) => byHostOrder(a.name, b.name))
  return groupHookQuestion(open, unreachable.sort(byHostOrder), scope)
}

/** The record for hosts already known to have a question open. */
export function groupHookQuestion(
  open: OpenHost[],
  unreachable: string[],
  scope: string
): GroupedHookQuestion {
  // Every command names the questions shown, so it can never answer for a host that was not.
  const shown = open.map((host) => host.id).join(',')
  const command = (choice: AgentHookQuestionChoice): string =>
    `orca agent hooks answer ${scope} --choice ${choice} --question ${shown}`
  return {
    open: open.length > 0,
    hosts: open,
    unreachable,
    title: AGENT_HOOK_QUESTION_TITLE,
    body: AGENT_HOOK_QUESTION_BODY,
    choices: HOST_WIDE_CHOICES,
    answerCommands:
      open.length > 0
        ? {
            'install-all': command('install-all'),
            'not-now': command('not-now'),
            'dont-ask-again': command('dont-ask-again')
          }
        : {}
  }
}

/** A typed number or id from the host-wide choices; anything else is Not now and never installs. */
export function parseHostWideChoice(input: string): AgentHookQuestionChoice {
  const answer = input.trim().toLowerCase()
  const picked = /^[1-9]$/.test(answer)
    ? HOST_WIDE_CHOICES[Number(answer) - 1]
    : HOST_WIDE_CHOICES.find((choice) => choice.id === answer)
  return picked?.id ?? 'not-now'
}

async function sendHookAnswer(
  host: HookQuestionHost,
  answer: { choice: AgentHookQuestionChoice; agent?: string; questionId?: string }
): Promise<HookAnswerReport> {
  const { result } = await host.client.call<AnswerResult>('agentHooks.answerOpenQuestion', answer, {
    timeoutMs: 120_000,
    ...sweepOptions(host)
  })
  return { host: host.name, ...result }
}

/**
 * Sends one answer to every host. Safe to repeat: a host that already has an answer keeps it. With
 * `questionIds`, a host is answered only for a question in that list, so a host whose question was not
 * shown (it was offline, or was paired later) is left open.
 */
export async function answerHookQuestions(
  hosts: readonly HookQuestionHost[],
  answer: { choice: AgentHookQuestionChoice; agent?: string },
  questionIds?: readonly string[]
): Promise<HookAnswerReport[]> {
  return Promise.all(
    hosts.map(async (host): Promise<HookAnswerReport> => {
      try {
        if (!questionIds) {
          return await sendHookAnswer(host, answer)
        }
        const { result } = await host.client.call<AgentHookOpenQuestion>(
          'agentHooks.openQuestion',
          undefined,
          sweepOptions(host)
        )
        if (result.open && !questionIds.includes(result.id)) {
          return { host: host.name, outcome: 'question-changed', statuses: [] }
        }
        // Always pinned: a host that looked closed and opens a question in between is not answered,
        // while one that is closed reports what it already holds.
        const questionId = result.open ? result.id : questionIds[0]
        return await sendHookAnswer(host, { ...answer, questionId })
      } catch (error) {
        const outcome = meansNoQuestion(error) ? 'no-question' : 'unreachable'
        return { host: host.name, outcome, statuses: [] }
      }
    })
  )
}

function list(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** What a terminal shows, and what an agent driving the CLI relays to its user word for word. */
export function formatGroupedHookQuestion(question: GroupedHookQuestion): string {
  const waiting =
    question.unreachable.length > 0
      ? [`Could not reach ${list(question.unreachable)}; run this again to check there.`]
      : []
  if (!question.open) {
    return ['Orca has no hook question open.', ...waiting].join('\n')
  }
  const agents = [...new Set(question.hosts.flatMap((host) => host.agents))]
  return [
    question.title,
    question.body,
    `Orca adds hooks to the agent settings on ${list(question.hosts.map((host) => host.name))} (${agents.join(', ')}).`,
    ...question.choices.map((choice, index) => `  ${index + 1}. ${choice.label} (${choice.id})`),
    'Ask the user, then run the command for their choice:',
    ...Object.values(question.answerCommands).map((command) => `  ${command}`),
    ...waiting
  ].join('\n')
}

export function formatHookAnswerReports(reports: readonly HookAnswerReport[]): string {
  return reports
    .map((report) => {
      const installed = report.statuses
        .filter((status) => status.state === 'installed')
        .map((status) => status.agent)
      switch (report.outcome) {
        case 'answered':
          return `${report.host}: answered${installed.length > 0 ? `, hooks installed for ${installed.join(', ')}` : ''}`
        case 'already-answered': {
          const stored =
            report.stored?.prompt === 'all'
              ? 'install for all agents'
              : report.stored?.prompt === 'never'
                ? "don't ask again"
                : 'answered per agent'
          return `${report.host}: already answered (${stored})`
        }
        case 'question-changed':
          return `${report.host}: not the question that was shown; read it again before answering`
        case 'no-question':
          return `${report.host}: no question open`
        case 'unreachable':
          return `${report.host}: unreachable, still open; run again`
      }
    })
    .join('\n')
}
