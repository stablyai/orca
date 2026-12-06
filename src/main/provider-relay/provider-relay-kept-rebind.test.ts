import { describe, expect, it } from 'vitest'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'

describe('kept-relay refusal copy gives executable recovery actions', () => {
  it('tells the person to restart Orca interactively, not to wait for a reconnect', () => {
    const error = new KeptProviderRelayUnreachableError('chat-copy-1')
    const diagnostic = error.providerDiagnostic?.text ?? ''
    // xiha 事项49 fault A4: the copy must name what the person can actually do. "Send again once
    // Orca reconnects to it" waits for something no restart performs; the refusal needs an action
    // (quit Orca the ordinary way; reopen from the desktop) that really unblocks the chat.
    expect(diagnostic).toMatch(/quit/i)
    expect(diagnostic).toMatch(/reopen|restart/i)
    expect(diagnostic).not.toMatch(/once Orca reconnects to it/)
  })

  it('never suggests ending any Orca process — the refusal proves nothing about the agent', () => {
    // xiha 事项49 收敛二轮2: unknown/kept does not prove the agent is gone and does not identify a
    // stale daemon generation, so the copy must not read as a kill guide at any point.
    for (const error of [
      new KeptProviderRelayUnreachableError('chat-copy-kill-1'),
      new KeptProviderRelayUnreachableError('chat-copy-kill-2', true)
    ]) {
      const diagnostic = error.providerDiagnostic?.text ?? ''
      expect(diagnostic).not.toMatch(/end (the stale|any orca daemon)/i)
      expect(diagnostic).not.toMatch(/kill/i)
    }
    // The primary variant names the boundary explicitly; the newer-Orca variant routes through
    // updating, which needs no daemon warning.
    expect(
      new KeptProviderRelayUnreachableError('chat-copy-kill-3').providerDiagnostic?.text
    ).toMatch(/don't end any Orca process by hand/i)
  })

  it('keeps the newer-Orca variant pointing at updating Orca', () => {
    const error = new KeptProviderRelayUnreachableError('chat-copy-2', true)
    const diagnostic = error.providerDiagnostic?.text ?? ''
    expect(diagnostic).toMatch(/update/i)
    expect(diagnostic).toMatch(/reopen|restart/i)
  })
})
