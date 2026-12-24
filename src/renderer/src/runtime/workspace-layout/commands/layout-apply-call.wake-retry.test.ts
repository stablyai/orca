import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE
} from '../../../../../shared/remote-runtime/recipe-vm-wake'
import type { LayoutApplyReply } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import { callLayoutApply } from './layout-apply-call'

type QueuedCall = { reject: unknown } | { resolve: unknown }

const START_PANE_WAKE_RETRY_BUDGET_MS = 180_000

function rpcRefusal(code: string, message: string): RuntimeRpcCallError {
  return new RuntimeRpcCallError({ id: 'layout-apply', ok: false, error: { code, message } })
}

function rpcSuccess(reply: LayoutApplyReply) {
  return { id: 'layout-apply', ok: true, result: reply }
}

describe('callLayoutApply wake retry for startPane', () => {
  let queue: QueuedCall[]
  let runtimeCall: ReturnType<typeof vi.fn>
  let fallback: QueuedCall | null

  beforeEach(() => {
    vi.useFakeTimers()
    queue = []
    fallback = null
    runtimeCall = vi.fn(() => {
      const next = queue.shift() ?? fallback
      if (!next) {
        throw new Error('Unexpected runtime.call invocation')
      }
      return 'reject' in next ? Promise.reject(next.reject) : Promise.resolve(next.resolve)
    })
    vi.stubGlobal('window', {
      api: {
        runtime: {
          call: runtimeCall
        }
      }
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it("a sleeping VM's startPane holds and resends after waking refusals until the VM is up", async () => {
    const reply: LayoutApplyReply = { ok: true, result: {} }
    queue.push(
      { reject: rpcRefusal(RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE, 'asleep') },
      { reject: rpcRefusal(RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE, 'waking') },
      { resolve: rpcSuccess(reply) }
    )
    const answer = vi.fn()
    const replied = vi.fn()

    callLayoutApply(
      { kind: 'local' },
      'wt-1',
      { type: 'startPane', tabId: 'tab-1', paneKey: 'pane-1' },
      answer,
      replied
    )

    expect(runtimeCall).toHaveBeenCalledTimes(1)
    expect(answer).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_100)
    expect(runtimeCall).toHaveBeenCalledTimes(2)
    expect(answer).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1_100)
    await vi.advanceTimersByTimeAsync(0)
    expect(runtimeCall).toHaveBeenCalledTimes(3)
    expect(replied).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith(reply)
  })

  it('a real start failure still fails fast', async () => {
    queue.push({ reject: rpcRefusal('method_not_found', 'missing') })
    const answer = vi.fn()
    const replied = vi.fn()

    callLayoutApply(
      { kind: 'local' },
      'wt-1',
      { type: 'startPane', tabId: 'tab-1', paneKey: 'pane-1' },
      answer,
      replied
    )

    await vi.advanceTimersByTimeAsync(0)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith(null)
    expect(replied).not.toHaveBeenCalled()
    expect(runtimeCall).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(runtimeCall).toHaveBeenCalledTimes(1)
  })

  it('a wake that outlasts the budget behaves like today', async () => {
    fallback = { reject: rpcRefusal(RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE, 'asleep') }
    const answer = vi.fn()
    const replied = vi.fn()

    callLayoutApply(
      { kind: 'local' },
      'wt-1',
      { type: 'startPane', tabId: 'tab-1', paneKey: 'pane-1' },
      answer,
      replied
    )

    await vi.advanceTimersByTimeAsync(START_PANE_WAKE_RETRY_BUDGET_MS + 5_000)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith(null)
    expect(replied).not.toHaveBeenCalled()
    expect(runtimeCall).toHaveBeenCalledTimes(181)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(runtimeCall).toHaveBeenCalledTimes(181)
  })

  it("restartPane keeps today's behavior", async () => {
    queue.push(
      { reject: rpcRefusal(RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE, 'asleep') },
      { resolve: rpcSuccess({ ok: true, result: {} }) }
    )
    const answer = vi.fn()
    const replied = vi.fn()

    callLayoutApply(
      { kind: 'local' },
      'wt-1',
      { type: 'restartPane', tabId: 'tab-1', paneKey: 'pane-1' },
      answer,
      replied
    )

    await vi.advanceTimersByTimeAsync(0)
    expect(answer).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledWith(null)
    expect(replied).not.toHaveBeenCalled()
    expect(runtimeCall).toHaveBeenCalledTimes(1)
  })
})
