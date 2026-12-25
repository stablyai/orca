import { afterEach, expect, vi } from 'vitest'

const loadAllRpcMethods = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('Explicit-registry tests must not consume the default RPC manifest')
  })
)

vi.mock('../../methods/rpc-method-registry', () => ({ loadAllRpcMethods }))

afterEach(() => {
  try {
    expect(loadAllRpcMethods).not.toHaveBeenCalled()
  } finally {
    loadAllRpcMethods.mockClear()
  }
})
