// A stalled goal fallback read holds the chat operation lane behind Stop, so aborting must release it.
import { expect, it } from 'vitest'
import { AGENT_SESSION_GOAL_CONTROL_COPY } from '#shared/agent-session/view/agent-session-goal-control-copy'
import { abortSignalReason } from '#shared/concurrency/abort-signal-reason'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { changeCodexThreadGoal } from './codex-structured-thread-goal'

it('releases a stalled fallback read when Stop aborts', async () => {
  let resolveRead: (value: { goal: null }) => void = () => {}
  let readStarted: () => void = () => {}
  const started = new Promise<void>((resolve) => {
    readStarted = resolve
  })
  const read = new Promise<{ goal: null }>((resolve) => {
    resolveRead = resolve
  })
  const connection: CodexAppServerConnection = {
    pid: 1,
    closed: false,
    request: async (method) => {
      if (method === 'thread/goal/set') {
        throw new CodexAppServerRequestError(method, -32602, 'no goal')
      }
      readStarted()
      return read
    },
    notify: () => {},
    respond: () => true,
    respondWithError: () => {},
    close: async () => true
  }
  const controller = new AbortController()
  let settled = false
  const result = changeCodexThreadGoal(
    { connection, threadId: 'thread' },
    { kind: 'status', status: 'active' },
    false,
    12_000,
    controller.signal
  ).then(
    () => {
      settled = true
      return 'resolved'
    },
    (error: unknown) => {
      settled = true
      return error
    }
  )
  await started
  controller.abort('stopped while starting')
  try {
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(settled).toBe(true)
    expect(await result).toBe(abortSignalReason(controller.signal))
  } finally {
    resolveRead({ goal: null })
    await result
  }
})

it('preserves the caller timeout and missing-goal response', async () => {
  let readTimeout: number | undefined
  const connection: CodexAppServerConnection = {
    pid: 1,
    closed: false,
    request: async (method, _params, options) => {
      if (method === 'thread/goal/set') {
        throw new CodexAppServerRequestError(method, -32602, 'no goal')
      }
      readTimeout = options?.timeoutMs
      return { goal: null }
    },
    notify: () => {},
    respond: () => true,
    respondWithError: () => {},
    close: async () => true
  }
  expect(
    await changeCodexThreadGoal(
      { connection, threadId: 'thread' },
      { kind: 'status', status: 'active' },
      false,
      12_000
    )
  ).toEqual({ ok: false, rejected: AGENT_SESSION_GOAL_CONTROL_COPY.noGoal })
  expect(readTimeout).toBe(12_000)
})
