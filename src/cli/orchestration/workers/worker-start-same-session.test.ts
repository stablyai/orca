import { expect, it } from 'vitest'
import { readSameSessionFlag } from './worker-start-same-session'

it('rejects --same-session values and excluded flag combinations locally (C1-6, C1-7)', () => {
  expect(() =>
    readSameSessionFlag(
      new Map<string, string | boolean>([
        ['same-session', 'false'],
        ['on', 'server'],
        ['task', 'task_1'],
        ['retry-of', 'ctx_1']
      ])
    )
  ).toThrow(/does not take a value/)

  expect(() =>
    readSameSessionFlag(
      new Map<string, string | boolean>([
        ['same-session', true],
        ['on', 'server'],
        ['task', 'task_1'],
        ['retry-of', 'ctx_1'],
        ['worktree', 'current']
      ])
    )
  ).toThrow(/--worktree/)

  expect(() =>
    readSameSessionFlag(
      new Map<string, string | boolean>([
        ['same-session', true],
        ['on', 'server'],
        ['task', 'task_1'],
        ['retry-of', 'ctx_1'],
        ['agent', 'codex']
      ])
    )
  ).toThrow(/--agent/)

  expect(
    readSameSessionFlag(
      new Map<string, string | boolean>([
        ['same-session', true],
        ['on', 'server'],
        ['task', 'task_1'],
        ['retry-of', 'ctx_1']
      ])
    )
  ).toBe(true)
})
