import { expect, it } from 'vitest'
import { toCodexAppServerResponseError } from '../../app-server/codex-app-server-request-error'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { changeCodexThreadGoal } from './codex-structured-thread-goal'

it('reports every goal change refused by goals = false as goalsDisabled', async () => {
  const requests: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: changeCodexThreadGoal reads only threadId and connection.request.
  const session = {
    threadId: 'thread-1',
    connection: {
      // The app-server's refusal for every goal method while `[features] goals = false`.
      request: async (method: string) => {
        requests.push(method)
        throw toCodexAppServerResponseError(method, {
          code: -32600,
          message: 'goals feature is disabled'
        })
      }
    }
  } as unknown as CodexSession
  const changes = [
    [{ kind: 'set', objective: 'ship it' }, false],
    [{ kind: 'set', objective: 'ship it' }, true],
    [{ kind: 'status', status: 'paused' }, false],
    [{ kind: 'clear' }, false]
  ] as const
  for (const [change, replacesGoal] of changes) {
    const result = await changeCodexThreadGoal(session, change, replacesGoal, undefined)
    expect(result).toMatchObject({ ok: false, goalsDisabled: true })
  }
  // A refused status change skips the missing-goal read, which goals = false refuses too.
  expect(requests).toEqual([
    'thread/goal/set',
    'thread/goal/clear',
    'thread/goal/set',
    'thread/goal/clear'
  ])
})

it('activates only a goal Codex still reports usage-limited, keeping a pause that landed first', async () => {
  for (const [status, activates] of [
    ['usageLimited', true],
    ['paused', false]
  ] as const) {
    const requests: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: changeCodexThreadGoal reads only threadId and connection.request.
    const session = {
      threadId: 'thread-1',
      connection: {
        request: async (method: string) => {
          requests.push(method)
          return method === 'thread/goal/get' ? { goal: { status } } : {}
        }
      }
    } as unknown as CodexSession
    const change = { kind: 'status', status: 'active', onlyFrom: 'usageLimited' } as const
    const result = await changeCodexThreadGoal(session, change, false, undefined)
    expect(result.ok).toBe(activates)
    expect(requests).toEqual(
      activates ? ['thread/goal/get', 'thread/goal/set'] : ['thread/goal/get']
    )
  }
})

it('gives up a stalled goal read when its operation is aborted', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: changeCodexThreadGoal reads only threadId and connection.request.
  const session = {
    threadId: 'thread-1',
    connection: { request: () => new Promise(() => {}) }
  } as unknown as CodexSession
  const abort = new AbortController()
  const change = { kind: 'status', status: 'active', onlyFrom: 'usageLimited' } as const
  const result = changeCodexThreadGoal(session, change, false, undefined, abort.signal)
  abort.abort()
  await expect(result).rejects.toThrow()
})
