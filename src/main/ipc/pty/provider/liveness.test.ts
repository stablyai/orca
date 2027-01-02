import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { verifyPtyStopped } from './liveness'

const DAEMON_ANSWER_MS = 28

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('proves a stop although the settle window ends while the daemon is answering', async () => {
  const provider: IPtyProvider = new LocalPtyProvider()
  vi.spyOn(provider, 'listProcesses').mockImplementation(async (opts) => {
    const budgetMs = (opts?.deadlineMs ?? Infinity) - Date.now()
    vi.setSystemTime(Date.now() + Math.min(budgetMs, DAEMON_ANSWER_MS))
    if (budgetMs < DAEMON_ANSWER_MS) {
      throw new Error(`Request listSessions timed out after ${budgetMs}ms`)
    }
    return []
  })

  const verdict = verifyPtyStopped(provider, 'pty', {
    keepHistory: true,
    deadlineMs: Date.now() + 11_500
  }).catch(String)
  await vi.runAllTimersAsync()

  expect(await verdict).toBe(true)
})
