import { expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { deliverTerminalAgentLaunchPrompt } from './agent-launch-terminal-prompt'

// #76757 left a minute of composer probes behind a four-second move.
it('cancels the blocked composer retry at the move deadline', async () => {
  vi.useFakeTimers()
  try {
    const controller = new AbortController()
    const composer = vi.fn(async () => ({ satisfied: false, blockedReason: 'dialog' }))
    const send = vi.fn()
    const runtime = Object.assign(new OrcaRuntimeService(partialRuntimeStore()), {
      waitForFreshWorkerComposer: composer,
      sendTerminalAgentPrompt: send
    })
    const delivery = deliverTerminalAgentLaunchPrompt({
      runtime,
      agent: 'claude',
      handle: 'test',
      freshLaunch: true,
      text: 'continue',
      signal: controller.signal,
      manualContinuation: { unconfirmed: () => {} }
    })
    await vi.advanceTimersByTimeAsync(4000)
    controller.abort()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(56000)
    expect(await delivery).toBe(false)
    expect(composer).toHaveBeenCalledTimes(5)
    expect(send).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
