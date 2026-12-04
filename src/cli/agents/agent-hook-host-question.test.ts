import { expect, it } from 'vitest'
import { AGENT_HOOK_QUESTION_CHOICES } from '../../shared/agent-hook-listener/configuration/agent-hook-question'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  answerHookQuestions,
  formatGroupedHookQuestion,
  formatHookAnswerReports,
  parseHostWideChoice,
  readHookQuestions,
  type HookQuestionHost
} from './agent-hook-host-question'

type Reply = (method: string, params: unknown) => unknown

function host(name: string, reply: Reply): HookQuestionHost {
  return {
    name,
    selector: name === 'this computer' ? '' : `--environment ${name}`,
    client: {
      call: async <TResult>(method: string, params?: unknown) => {
        const result = reply(method, params)
        if (result instanceof Error) {
          throw result
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each fake returns the shape its method's caller reads
        return { id: 'x', ok: true as const, result: result as TResult, _meta: { runtimeId: name } }
      }
    }
  }
}

const open = (id: string) => ({
  open: true,
  id,
  agents: ['claude', 'codex', 'grok'],
  title: 'Orca works best with hooks',
  body: 'body',
  choices: AGENT_HOOK_QUESTION_CHOICES
})
const older = new RuntimeClientError('method_not_found', 'Unknown method')
const neverNew = new RuntimeClientError(
  'runtime_error',
  'There is no hook question to answer on this computer.'
)
const offline = new RuntimeClientError('runtime_unavailable', 'connect ECONNREFUSED')

it('groups every open host into one question and keeps an unreachable host apart', async () => {
  const question = await readHookQuestions(
    [
      host('this computer', () => ({ open: false })),
      host('build-1', (method) =>
        method === 'preflight.installedAgents' ? { agents: ['claude', 'aider'] } : open('hq_1')
      ),
      host('build-2', () => older),
      host('build-3', () => offline),
      host('build-4', (method) => (method === 'preflight.installedAgents' ? offline : open('hq_4')))
    ],
    '--hosts all'
  )
  expect(question.open).toBe(true)
  expect(question.hosts).toEqual([
    { name: 'build-1', id: 'hq_1', agents: ['claude'] },
    { name: 'build-4', id: 'hq_4', agents: ['claude', 'codex', 'grok'] }
  ])
  expect(question.unreachable).toEqual(['build-3'])
  expect(question.answerCommands).toEqual({
    'install-all': 'orca agent hooks answer --hosts all --choice install-all --question hq_1,hq_4',
    'not-now': 'orca agent hooks answer --hosts all --choice not-now --question hq_1,hq_4',
    'dont-ask-again':
      'orca agent hooks answer --hosts all --choice dont-ask-again --question hq_1,hq_4'
  })
  const text = formatGroupedHookQuestion(question).split('\n')
  expect(text).toContain(
    'Orca adds hooks to the agent settings on build-1 and build-4 (claude, codex, grok).'
  )
  expect(text).toContain(
    '  orca agent hooks answer --hosts all --choice install-all --question hq_1,hq_4'
  )
  // Install names one agent, so a question for whole hosts never offers it.
  expect(question.choices.map((choice) => choice.id)).toEqual([
    'install-all',
    'not-now',
    'dont-ask-again'
  ])
  expect(['1', '2', '3', 'install', '', '9'].map(parseHostWideChoice)).toEqual([
    'install-all',
    'not-now',
    'dont-ask-again',
    'not-now',
    'not-now',
    'not-now'
  ])
  expect(text).toContain('Could not reach build-3; run this again to check there.')
})

it('offers no answer command when nothing is open', async () => {
  const question = await readHookQuestions([host('this computer', () => ({ open: false }))], '')
  expect(question).toMatchObject({ open: false, hosts: [], unreachable: [], answerCommands: {} })
  expect(formatGroupedHookQuestion(question)).toBe('Orca has no hook question open.')
})

it('reports each host once, so repeating an answer is safe', async () => {
  const sent: unknown[] = []
  const reports = await answerHookQuestions(
    [
      host('build-1', (_method, params) => {
        sent.push(params)
        return { outcome: 'answered', statuses: [{ agent: 'claude', state: 'installed' }] }
      }),
      host('build-2', () => ({
        outcome: 'already-answered',
        statuses: [],
        stored: { prompt: 'never', consent: {} }
      })),
      host('build-3', () => neverNew),
      host('build-4', () => older),
      host('build-5', () => offline)
    ],
    { choice: 'install-all' }
  )
  expect(sent).toEqual([{ choice: 'install-all' }])
  expect(reports.map((report) => report.outcome)).toEqual([
    'answered',
    'already-answered',
    'no-question',
    'no-question',
    'unreachable'
  ])
  expect(formatHookAnswerReports(reports).split('\n')).toEqual([
    'build-1: answered, hooks installed for claude',
    "build-2: already answered (don't ask again)",
    'build-3: no question open',
    'build-4: no question open',
    'build-5: unreachable, still open; run again'
  ])
})

it('answers only the questions that were shown', async () => {
  const sent: string[] = []
  let closedParams: unknown
  const answering = (name: string, id: string): HookQuestionHost =>
    host(name, (method, params) => {
      if (method === 'agentHooks.openQuestion') {
        return open(id)
      }
      sent.push(`${name}:${JSON.stringify(params)}`)
      return { outcome: 'answered', statuses: [] }
    })
  const reports = await answerHookQuestions(
    [
      answering('shown', 'hq_shown'),
      // Offline when the question was read, or paired afterwards: its question was never shown.
      answering('not-shown', 'hq_other'),
      host('closed', (method, params) => {
        if (method === 'agentHooks.openQuestion') {
          return { open: false }
        }
        closedParams = params
        return { outcome: 'already-answered', statuses: [], stored: { prompt: 'all', consent: {} } }
      })
    ],
    { choice: 'install-all' },
    ['hq_shown']
  )
  expect(sent).toEqual(['shown:{"choice":"install-all","questionId":"hq_shown"}'])
  // A host that looked closed is still sent the pin, so a question opening meanwhile is not answered.
  expect(closedParams).toEqual({ choice: 'install-all', questionId: 'hq_shown' })
  expect(reports.map((report) => report.outcome)).toEqual([
    'answered',
    'question-changed',
    'already-answered'
  ])
})
