import { afterEach, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from './runtime-rpc-call'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('ends a stalled local automation read at its deadline and leaves a stalled write waiting', async () => {
  vi.useFakeTimers()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.stubGlobal('window', { api: { runtime: { call: () => new Promise(() => {}) } } })
  const read = vi.fn()
  const write = vi.fn()
  const local = { kind: 'local' as const }
  void callRuntimeRpc<unknown>(local, 'automation.list', undefined, { timeoutMs: 15_000 }).catch(
    read
  )
  void callRuntimeRpc<unknown>(local, 'automation.create', {}, { timeoutMs: 15_000 }).then(
    write,
    write
  )

  await vi.advanceTimersByTimeAsync(14_999)
  expect(read).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)

  expect(read.mock.calls[0]?.[0]).toMatchObject({
    name: 'RuntimeRpcDeadlineError',
    message: 'Runtime request timed out before automation.list completed'
  })
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('automation.list'))
  await vi.advanceTimersByTimeAsync(600_000)
  expect(write).not.toHaveBeenCalled()
})
