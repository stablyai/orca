import { describe, expect, it, vi } from 'vitest'
import { encodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'
import { DeepLinkState } from './deep-link-state'

const VALID_PUBLIC_KEY = Buffer.alloc(32, 7).toString('base64')
const validLink = encodePairingOffer({
  v: 2,
  endpoint: 'ws://192.168.1.25:41000/runtime',
  deviceToken: 'tok-123',
  publicKeyB64: VALID_PUBLIC_KEY,
  scope: 'runtime'
})
const secondLink = encodePairingOffer({
  v: 2,
  endpoint: 'ws://10.0.0.8:42000/runtime',
  deviceToken: 'tok-456',
  publicKeyB64: VALID_PUBLIC_KEY,
  scope: 'runtime'
})

describe('DeepLinkState remote pairing', () => {
  it('accepts pair links and keeps the latest single-slot payload until consumed once', () => {
    const state = new DeepLinkState()
    expect(state.accepts(validLink)).toBe(true)
    expect(state.accepts('orca://pair?code=bad')).toBe(true)
    expect(state.accepts('orca://unknown/abc')).toBe(false)

    const publish = vi.fn()
    expect(state.capture([`${validLink}&name=First`, `${secondLink}&name=Second`], publish)).toBe(
      true
    )
    expect(publish).toHaveBeenCalledTimes(2)
    expect(publish).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'remote-pair',
        payload: expect.objectContaining({ ok: true })
      })
    )

    const latest = state.consumeRemotePair()
    expect(latest).toMatchObject({ ok: true, name: 'Second', displayEndpoint: '10.0.0.8:42000' })
    expect(state.consumeRemotePair()).toBeNull()
  })

  it('keeps typed failures so the renderer can explain expired or mobile-only links', () => {
    const state = new DeepLinkState()
    const publish = vi.fn()
    state.capture(['orca://pair?code=SECRET-PAIRING-CODE'], publish)
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'remote-pair',
        payload: expect.objectContaining({ ok: false, kind: 'incomplete-code' })
      })
    )
    const failure = state.consumeRemotePair()
    expect(failure).toMatchObject({ ok: false, kind: 'incomplete-code' })
    expect(JSON.stringify(failure)).not.toContain('SECRET-PAIRING-CODE')
  })

  it('hands successful pair links to another instance and drops failures', () => {
    const state = new DeepLinkState()
    state.capture([`${validLink}&name=Example`])
    expect(state.drainArguments()).toEqual([`${validLink}&name=Example`])
    expect(state.consumeRemotePair()).toBeNull()

    state.capture(['orca://pair?code=bad'])
    expect(state.drainArguments()).toEqual([])
  })

  it('never logs the link or its code', () => {
    const spies = (['log', 'info', 'warn', 'error'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {})
    )
    const state = new DeepLinkState()
    state.capture([`${validLink}&name=Example`, 'orca://pair?code=SECRET-PAIRING-CODE'])
    state.consumeRemotePair()
    expect(spies.every((spy) => spy.mock.calls.length === 0)).toBe(true)
    spies.forEach((spy) => spy.mockRestore())
  })
})
