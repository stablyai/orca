import { afterEach, expect, it } from 'vitest'
import { beginTrackedRpcCall, resetSlowRpcTraceStateForTests } from './slow-rpc-trace'
import { setActiveSink } from './tracer'

afterEach(() => {
  setActiveSink(null)
  resetSlowRpcTraceStateForTests()
})

it('keeps bursts and reports method and global losses separately', () => {
  const spans: unknown[] = []
  setActiveSink({ push: (record) => spans.push(record), flush() {}, close() {} })
  let end = 5_000
  function burst(method: string, count: number) {
    for (let i = 0; i < count; i++) {
      let now = end - 2_100
      const finish = beginTrackedRpcCall({ scope: 'remote', method }, () => now)
      now = end
      finish('ok')
    }
  }
  burst('first', 12)
  expect(spans).toHaveLength(8)
  for (let i = 1; i < 10; i++) {
    burst(`method.${i}`, 8)
  }
  expect(spans).toHaveLength(64)
  end += 15_000
  burst('other', 1)
  expect(spans.at(-1)).toMatchObject({ attributes: { globalSuppressedCount: 16 } })
  expect(spans.at(-1)).not.toHaveProperty('attributes.suppressedCount')
  burst('first', 1)
  expect(spans.at(-1)).toMatchObject({ attributes: { suppressedCount: 4 } })
  expect(spans.at(-1)).not.toHaveProperty('attributes.globalSuppressedCount')
})
