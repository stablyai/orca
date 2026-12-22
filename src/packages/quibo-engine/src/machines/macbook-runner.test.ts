import { describe, expect, it } from 'vitest'
import { isValidTailscaleHost, resolveMacBookRunnerState } from './macbook-runner'

describe('Phase 4 groundwork: feature-flagged MacBook remote runner', () => {
  it('stays disabled when QUIBO_MACBOOK_RUNNER is off', () => {
    const state = resolveMacBookRunnerState({
      QUIBO_MACBOOK_TAILSCALE_HOST: 'omars-macbook.tailef53cb.ts.net'
    })
    expect(state.enabled).toBe(false)
  })

  it('rejects non-Tailscale hosts even when the feature flag is on', () => {
    expect(isValidTailscaleHost('example.com')).toBe(false)
    expect(isValidTailscaleHost('192.168.1.20')).toBe(false)
    expect(isValidTailscaleHost('omars-macbook.tailef53cb.ts.net')).toBe(true)
    expect(isValidTailscaleHost('100.98.41.7')).toBe(true)

    const state = resolveMacBookRunnerState({
      QUIBO_MACBOOK_RUNNER: '1',
      QUIBO_MACBOOK_TAILSCALE_HOST: 'public.example.com'
    })
    expect(state.enabled).toBe(false)
  })

  it('resolves Tailscale RPC URL and caps workers at <= 2 when enabled', () => {
    const state = resolveMacBookRunnerState({
      QUIBO_MACBOOK_RUNNER: '1',
      QUIBO_MACBOOK_TAILSCALE_HOST: 'omars-macbook.tailef53cb.ts.net',
      QUIBO_MACBOOK_ORCAD_PORT: '17745',
      QUIBO_MACBOOK_MAX_WORKERS: '8'
    })
    expect(state.enabled).toBe(true)
    if (state.enabled) {
      expect(state.rpcUrl).toBe('ws://omars-macbook.tailef53cb.ts.net:17745')
      expect(state.target.maxWorkers).toBe(2)
    }
  })
})
