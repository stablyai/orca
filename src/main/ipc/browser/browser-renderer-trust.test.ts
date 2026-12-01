import { describe, expect, it } from 'vitest'
import type { MainRendererSender } from '../renderer-requests/main-renderer-sender-trust'
import {
  isTrustedBrowserRenderer,
  registerBrowserPopoutRendererWebContentsId,
  setTrustedBrowserRendererWebContentsId
} from './browser-renderer-trust'

function sender(id: number, destroyed = false): MainRendererSender {
  return {
    id,
    isDestroyed: () => destroyed,
    getType: () => 'window',
    getURL: () => 'file:///popout.html'
  } satisfies MainRendererSender
}

describe('isTrustedBrowserRenderer', () => {
  it('admits a browser popout only while its window is live', () => {
    setTrustedBrowserRendererWebContentsId(1)
    expect(isTrustedBrowserRenderer(sender(1))).toBe(true)
    expect(isTrustedBrowserRenderer(sender(7))).toBe(false)

    const release = registerBrowserPopoutRendererWebContentsId(7)
    expect(isTrustedBrowserRenderer(sender(7))).toBe(true)
    expect(isTrustedBrowserRenderer(sender(8))).toBe(false)
    expect(isTrustedBrowserRenderer(sender(7, true))).toBe(false)

    release()
    expect(isTrustedBrowserRenderer(sender(7))).toBe(false)
  })
})
