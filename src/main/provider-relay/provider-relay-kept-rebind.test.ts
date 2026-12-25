import { describe, expect, it } from 'vitest'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'

describe('kept-relay refusal copy gives executable recovery actions', () => {
  it('tells the person to restart Orca interactively, not to wait for a reconnect', () => {
    const error = new KeptProviderRelayUnreachableError('chat-copy-1')
    const diagnostic = error.providerDiagnostic?.text ?? ''
    // Tell the user to quit and reopen Orca instead of waiting passively for a reconnect.
    expect(diagnostic).toMatch(/quit/i)
    expect(diagnostic).toMatch(/reopen|restart/i)
    expect(diagnostic).not.toMatch(/once Orca reconnects to it/)
  })

  it('never suggests ending any Orca process — the refusal proves nothing about the agent', () => {
    // Unknown/kept does not prove the agent exited or identify a stale daemon generation.
    for (const error of [
      new KeptProviderRelayUnreachableError('chat-copy-kill-1'),
      new KeptProviderRelayUnreachableError('chat-copy-kill-2', 'newer-orca')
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
    const error = new KeptProviderRelayUnreachableError('chat-copy-2', 'newer-orca')
    const diagnostic = error.providerDiagnostic?.text ?? ''
    expect(diagnostic).toMatch(/update/i)
    expect(diagnostic).toMatch(/reopen|restart/i)
  })
})
