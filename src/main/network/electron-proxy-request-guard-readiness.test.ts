import { describe, expect, it, vi } from 'vitest'

const { getProxySessionApplicationReadinessMock } = vi.hoisted(() => ({
  getProxySessionApplicationReadinessMock: vi.fn()
}))

vi.mock('./proxy-settings', () => ({
  getProxySessionApplicationReadiness: getProxySessionApplicationReadinessMock
}))

import { installElectronProxyRequestGuard } from './electron-proxy-request-guard'

type CapturedRequest = (
  details: unknown,
  callback: (response: { cancel?: true } | Record<string, never>) => void
) => void

function capturedGuard(): CapturedRequest {
  let handler: CapturedRequest | undefined
  const session = {
    webRequest: {
      onBeforeRequest(captured: CapturedRequest) {
        handler = captured
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard only uses webRequest.onBeforeRequest.
  installElectronProxyRequestGuard(session as never)
  if (!handler) {
    throw new Error('installElectronProxyRequestGuard did not register a handler')
  }
  return handler
}

function answerFor(
  readiness: boolean | Promise<boolean>,
  settled: boolean
): Promise<{ cancel?: true } | Record<string, never>> {
  getProxySessionApplicationReadinessMock.mockReset()
  getProxySessionApplicationReadinessMock.mockReturnValueOnce(readiness).mockReturnValue(settled)
  return new Promise((resolve) => {
    capturedGuard()(null, (response) => resolve(response))
  })
}

describe('installElectronProxyRequestGuard readiness settlement', () => {
  it('answers synchronously for a boolean readiness', async () => {
    await expect(answerFor(true, true)).resolves.toEqual({})
    await expect(answerFor(false, false)).resolves.toEqual({ cancel: true })
  })

  it('answers when a promised readiness resolves', async () => {
    await expect(answerFor(Promise.resolve(true), true)).resolves.toEqual({})
    await expect(answerFor(Promise.resolve(false), false)).resolves.toEqual({ cancel: true })
  })

  it('fails closed and answers cancel when the readiness promise rejects (#43913)', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      await expect(
        answerFor(Promise.reject(new Error('proxy transition failed')), false)
      ).resolves.toEqual({ cancel: true })
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})
