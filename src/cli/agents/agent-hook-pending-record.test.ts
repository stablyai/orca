import { expect, it, vi } from 'vitest'
import {
  commandHookQuestionHost,
  formatHookQuestionNotice,
  hookQuestionRecord,
  withHookQuestion
} from './agent-hook-pending-record'
import type { HookQuestionHost } from './agent-hook-host-question'

function hostAnswering(installed: string[] | Error, calls: string[] = []): HookQuestionHost {
  return {
    name: 'build-1',
    selector: '--environment build-1',
    client: {
      call: async <TResult>(method: string) => {
        calls.push(method)
        if (installed instanceof Error) {
          throw installed
        }
        const result = { agents: installed }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake returns the shape preflight.installedAgents callers read
        return { id: 'x', ok: true as const, result: result as TResult, _meta: { runtimeId: 'r' } }
      }
    }
  }
}

it('tells a script the exact commands for a host whose status says a question is open', async () => {
  const record = await hookQuestionRecord(
    { hookQuestion: { id: 'hq_1', agents: ['claude', 'codex', 'grok'] } },
    hostAnswering(['claude', 'aider']),
    true
  )
  expect(record).toMatchObject({
    id: 'hq_1',
    host: { name: 'build-1', selector: '--environment build-1' },
    agents: ['claude'],
    title: 'Orca works best with hooks',
    answerCommands: {
      'install-all':
        'orca agent hooks answer --environment build-1 --choice install-all --question hq_1',
      'not-now': 'orca agent hooks answer --environment build-1 --choice not-now --question hq_1',
      'dont-ask-again':
        'orca agent hooks answer --environment build-1 --choice dont-ask-again --question hq_1'
    }
  })
  expect(record?.choices.map((choice) => choice.id)).toEqual([
    'install-all',
    'not-now',
    'dont-ask-again'
  ])
  expect(record && formatHookQuestionNotice(record)).toBe(
    'Hooks question open on build-1 (claude). Ask the user, then run: orca agent hooks question --environment build-1'
  )
})

it('says nothing and asks the host nothing when no question is open or the feature is off', async () => {
  const calls: string[] = []
  const host = hostAnswering(['claude'], calls)
  expect(await hookQuestionRecord({}, host, true)).toBeUndefined()
  expect(await hookQuestionRecord(undefined, host, true)).toBeUndefined()
  expect(
    await hookQuestionRecord({ hookQuestion: { id: 'hq_1', agents: ['claude'] } }, host, false)
  ).toBeUndefined()
  expect(calls).toEqual([])

  // Output for every host without a question is the very object the command already had.
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
  const result = { environment: { name: 'build-1' } }
  expect(withHookQuestion(result, undefined, false)).toBe(result)
  expect(withHookQuestion(result, undefined, true)).toBe(result)
  expect(stderr).not.toHaveBeenCalled()
  stderr.mockRestore()
})

it('names this computer, or the saved server a command was pointed at', () => {
  const client = hostAnswering([]).client
  expect(commandHookQuestionHost(client, new Map())).toMatchObject({
    name: 'this computer',
    selector: '--environment local'
  })
  expect(commandHookQuestionHost(client, new Map([['environment', 'Build box']]))).toMatchObject({
    name: 'Build box',
    selector: "--environment 'Build box'"
  })
})
