import { promiseHooks } from 'node:v8'
import { expect, it, vi } from 'vitest'

// PR #70485 allocated a Promise for each one-way preview acknowledgement.
it('acknowledges direct preview output synchronously without allocating promises', async () => {
  vi.doMock('../../../shared/backend/desktop-core-owner-switch', () => ({
    TOPO_DESKTOP_CORE_OWNER_IS_BACKEND: true
  }))
  let sent = 0
  const frames = new Set<unknown>()
  const payloads = new Set<unknown>()
  vi.doMock('../../usage/backend-port-client', () => ({
    sendStream: (frame: { p: unknown }) => {
      frames.add(frame)
      payloads.add(frame.p)
      sent++
    },
    onReconnected: () => () => {},
    onPortOpen: () => () => {}
  }))
  const { terminalPreviewApi } = await import('./terminal-preview-bridge')
  let returnedPromises = 0
  let promises = 0
  // Bun runs the unit suite without V8 hooks. The Node perf suite also counts internal allocations.
  const stop = process.versions.bun
    ? undefined
    : promiseHooks.onInit(() => {
        promises++
      })
  try {
    for (let i = 0; i < 1000; i++) {
      if (terminalPreviewApi.ack('a', i + 1) !== undefined) {
        returnedPromises++
      }
    }
  } finally {
    stop?.()
  }
  expect(sent).toBe(1000)
  expect(returnedPromises).toBe(0)
  if (stop) {
    expect(promises).toBe(0)
  }
  expect(frames.size).toBe(1)
  expect(payloads.size).toBe(1)
})
