import { describe, expect, it, vi } from 'vitest'
import { MOBILE_RPC_METHOD_ALLOWLIST } from '../../rpc/server/runtime-rpc-mobile-method-allowlist'
import { RuntimeBrowserCapture } from './browser-capture'

function captureWith(evaluated: { result: string; origin: string }) {
  const evaluate = vi.fn().mockResolvedValue(evaluated)
  const capture = new RuntimeBrowserCapture({
    resolveBrowserCommandTarget: async () => ({ worktreeId: 'wt', browserPageId: 'page' }),
    requireAgentBrowserBridge: () => Object.assign(Object.create(null), { evaluate })
  })
  return { capture, evaluate }
}

describe('browser.copySelection', () => {
  it('lets a phone read the page selection but never run its own script', () => {
    expect(MOBILE_RPC_METHOD_ALLOWLIST.has('browser.copySelection')).toBe(true)
    expect(MOBILE_RPC_METHOD_ALLOWLIST.has('browser.eval')).toBe(false)
  })

  it('returns the text the page copy script reports', async () => {
    const { capture, evaluate } = captureWith({
      result: JSON.stringify({ text: 'hello' }),
      origin: 'https://example.com'
    })
    await expect(capture.browserCopySelection({ page: 'page' })).resolves.toEqual({
      text: 'hello',
      tooLarge: false,
      forwardKeypress: false
    })
    expect(evaluate).toHaveBeenCalledTimes(1)
    expect(evaluate.mock.calls[0]?.[1]).toBe('wt')
    expect(evaluate.mock.calls[0]?.[2]).toBe('page')
  })

  it('reports an oversized selection and an unreachable frame without text', async () => {
    const tooLarge = captureWith({ result: JSON.stringify({ tooLarge: true }), origin: '' })
    await expect(tooLarge.capture.browserCopySelection({})).resolves.toEqual({
      text: '',
      tooLarge: true,
      forwardKeypress: false
    })
    const framed = captureWith({ result: JSON.stringify({ forwardKeypress: true }), origin: '' })
    await expect(framed.capture.browserCopySelection({})).resolves.toEqual({
      text: '',
      tooLarge: false,
      forwardKeypress: true
    })
  })
})
