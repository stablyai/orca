import { expect, it, vi } from 'vitest'
import * as policy from './terminal-webgl-auto-policy'

it('keeps a Windows hardware answer while a context is live (#96211)', () => {
  const screen = new EventTarget()
  let renderer = 'NVIDIA GeForce'
  let contextRequests = 0
  vi.stubGlobal('navigator', { platform: 'Win32', userAgent: '' })
  vi.stubGlobal('window', { screen })
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => {
        contextRequests += 1
        return {
          getExtension: (name: string) =>
            name === 'WEBGL_debug_renderer_info'
              ? { UNMASKED_RENDERER_WEBGL: 1, UNMASKED_VENDOR_WEBGL: 2 }
              : null,
          getParameter: () => renderer
        }
      }
    })
  })
  policy.resetTerminalWebglAutoDecision()
  try {
    policy.updateLiveTerminalWebglContextCount?.(1)
    try {
      for (let now = 0; now <= 600_000; now += 1_000) {
        expect(policy.getTerminalWebglAutoDecision(now).allowWebgl).toBe(true)
      }
      expect(contextRequests).toBe(1)
      renderer = 'Microsoft Basic Render Driver'
      screen.dispatchEvent(new Event('change'))
      expect(contextRequests).toBe(1)
      expect(policy.getTerminalWebglAutoDecision(600_001).allowWebgl).toBe(false)
      expect(contextRequests).toBe(2)
      renderer = 'NVIDIA GeForce'
      expect(policy.getTerminalWebglAutoDecision(630_001).allowWebgl).toBe(true)
      expect(contextRequests).toBe(3)
    } finally {
      policy.updateLiveTerminalWebglContextCount?.(-1)
    }
    expect(policy.getTerminalWebglAutoDecision(660_001).allowWebgl).toBe(true)
    expect(contextRequests).toBe(4)
  } finally {
    policy.resetTerminalWebglAutoDecision()
    vi.unstubAllGlobals()
  }
})
