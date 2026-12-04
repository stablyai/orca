import { expect, it, vi } from 'vitest'
import {
  commandHookQuestionHost,
  formatHookQuestionNotice,
  hookQuestionRecord,
  withHookQuestion
} from './agent-hook-pending-record'

const saved = { name: 'build-1', selector: '--environment build-1' }

it('tells a script the exact commands for a host whose status says a question is open', () => {
  const record = hookQuestionRecord({ hookQuestion: { id: 'hq_1' } }, saved, true)
  expect(record).toMatchObject({
    id: 'hq_1',
    host: saved,
    title: 'Orca works best with hooks',
    questionCommand: 'orca agent hooks question --environment build-1',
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
    'Hooks question open on build-1. Ask the user, then run: orca agent hooks question --environment build-1'
  )
})

it('says nothing when no question is open or the feature is off', () => {
  expect(hookQuestionRecord({}, saved, true)).toBeUndefined()
  expect(hookQuestionRecord(undefined, saved, true)).toBeUndefined()
  expect(hookQuestionRecord({ hookQuestion: { id: 'hq_1' } }, saved, false)).toBeUndefined()

  // Output for every host without a question is the very object the command already had.
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
  const result = { environment: { name: 'build-1' } }
  expect(withHookQuestion(result, undefined, false)).toBe(result)
  expect(withHookQuestion(result, undefined, true)).toBe(result)
  expect(stderr).not.toHaveBeenCalled()
  stderr.mockRestore()
})

it('names the host the connection reaches, never this computer for a remote one', () => {
  const local = { isRemote: false, environmentSelector: null }
  expect(commandHookQuestionHost(local, new Map())).toEqual({
    name: 'this computer',
    selector: '--environment local'
  })
  // Selected by ORCA_ENVIRONMENT or --host: no --environment flag was typed.
  expect(
    commandHookQuestionHost({ isRemote: true, environmentSelector: 'build-1' }, new Map())
  ).toEqual(saved)
  expect(
    commandHookQuestionHost(
      { isRemote: true, environmentSelector: 'env_123' },
      new Map([['environment', 'Build box']])
    )
  ).toEqual({ name: 'Build box', selector: "--environment 'Build box'" })

  // A pairing code cannot be printed back, so no command is offered that would reach this computer.
  const paired = commandHookQuestionHost({ isRemote: true, environmentSelector: null }, new Map())
  const record = hookQuestionRecord({ hookQuestion: { id: 'hq_1' } }, paired, true)
  expect(record?.answerCommands).toEqual({})
  expect(record && formatHookQuestionNotice(record)).toBe(
    'Hooks question open on the server this pairing code reaches. Ask the user, then answer it there. Save the server with `orca environment add`, then run: orca agent hooks question --environment <name>'
  )
})
