import { vi } from 'vitest'
import type { AgentWaitResult } from '../../../shared/agent-conversations/agent-conversation-contracts'
import * as waitVerdicts from './agent-conversation-wait-verdict'

export async function finishAfterFirstVerdict(
  startWait: () => Promise<AgentWaitResult>,
  finish: () => void | Promise<unknown>
): Promise<AgentWaitResult> {
  const firstVerdict = Promise.withResolvers<void>()
  const read = waitVerdicts.readAgentSendVerdict
  const spy = vi
    .spyOn(waitVerdicts, 'readAgentSendVerdict')
    .mockImplementationOnce(async (...args) => {
      const verdict = await read(...args)
      // Let the wait retain the verdict and enter its long poll before the test releases it.
      setImmediate(firstVerdict.resolve)
      return verdict
    })
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  try {
    const waiting = startWait()
    await Promise.race([firstVerdict.promise, waiting])
    await finish()
    return await waiting
  } finally {
    vi.useRealTimers()
    spy.mockRestore()
  }
}
