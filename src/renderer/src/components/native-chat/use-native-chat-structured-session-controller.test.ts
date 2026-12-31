import { describe, expect, it } from 'vitest'
import { resolveStructuredSessionActiveAgent } from './use-native-chat-structured-session-controller'

describe('resolveStructuredSessionActiveAgent', () => {
  it('orders status and observed options evidence by switch fence, breaking ties to status', () => {
    // Retained status at A(0) while options read returns B(2).
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: 'claude',
        statusSwitchFence: 0,
        observed: { agent: 'antigravity', providerSwitchedAtFence: 2 },
        homeAgent: null,
        tabAgent: 'claude'
      })
    ).toBe('antigravity')

    // B status skipped, C(4) arrives in options; delayed B(2) status still loses to C(4).
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: 'antigravity',
        statusSwitchFence: 2,
        observed: { agent: 'codex', providerSwitchedAtFence: 4 },
        homeAgent: null,
        tabAgent: 'claude'
      })
    ).toBe('codex')

    // Tie at fence 4: status wins ties.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: 'claude',
        statusSwitchFence: 4,
        observed: { agent: 'codex', providerSwitchedAtFence: 4 },
        homeAgent: null,
        tabAgent: 'claude'
      })
    ).toBe('claude')

    // Missing status retains observed agent.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: null,
        statusSwitchFence: null,
        observed: { agent: 'codex', providerSwitchedAtFence: 4 },
        homeAgent: 'claude',
        tabAgent: 'claude'
      })
    ).toBe('codex')
  })

  it('keeps legacy untagged hosts on status and falls back to matching Home then tab when evidence is absent', () => {
    // Legacy untagged host: status has no providerSwitchedAtFence.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: 'claude',
        statusSwitchFence: null,
        observed: { agent: 'antigravity', providerSwitchedAtFence: 2 },
        homeAgent: 'codex',
        tabAgent: 'claude'
      })
    ).toBe('claude')

    // No status or observation: matching Home agent beats stale tab agent.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: null,
        statusSwitchFence: null,
        observed: null,
        homeAgent: 'antigravity',
        tabAgent: 'claude'
      })
    ).toBe('antigravity')

    // Ordinary chat with no evidence falls back to tab agent.
    expect(
      resolveStructuredSessionActiveAgent({
        statusAgent: null,
        statusSwitchFence: null,
        observed: null,
        homeAgent: null,
        tabAgent: 'claude'
      })
    ).toBe('claude')
  })
})
