import { describe, expect, it, vi } from 'vitest'
import { withinAgentModelCatalogRead } from './agent-model-catalog-operation'

function operation(signal: AbortSignal, deadline?: number) {
  return {
    ...(deadline === undefined ? {} : { deadline }),
    retirement: 1,
    signal,
    controller: new AbortController(),
    current: (options?: { ignoreDeadline: true }) =>
      !signal.aborted && (options?.ignoreDeadline || deadline === undefined || deadline > 0)
  }
}

describe('withinAgentModelCatalogRead', () => {
  it('releases a no-deadline wait when the caller signal aborts', async () => {
    const caller = new AbortController()
    const op = operation(caller.signal)
    const pending = Promise.withResolvers<void>()
    const read = withinAgentModelCatalogRead(op, async () => {
      await pending.promise
      return 'value'
    })
    caller.abort(new Error('cancelled'))
    await expect(read).resolves.toBeUndefined()
    pending.resolve()
  })

  it('releases a deadline wait when the caller signal aborts', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(0)
      const caller = new AbortController()
      const op = operation(caller.signal, 60_000)
      const pending = Promise.withResolvers<void>()
      const read = withinAgentModelCatalogRead(op, async () => {
        await pending.promise
        return 'value'
      })
      caller.abort(new Error('cancelled'))
      await expect(read).resolves.toBeUndefined()
      pending.resolve()
    } finally {
      vi.useRealTimers()
    }
  })
})
