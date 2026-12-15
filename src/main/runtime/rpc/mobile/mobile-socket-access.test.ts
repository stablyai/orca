import { describe, expect, it, vi } from 'vitest'
import nacl from 'tweetnacl'
import { MobileSocketAccess, type MobileAccessAuthority } from './mobile-socket-access'
import { freshRegistry, harness, sign } from './device-key-auth.test-fixture'

describe('enterprise mobile admission', () => {
  it.each(['direct', 'relay'])(
    'verifies the %s transcript before RPC and disconnects on policy change',
    async (transport) => {
      const registry = freshRegistry()
      const phone = registry.addDevice('Phone', 'mobile')
      let mode: ReturnType<MobileAccessAuthority['getMobileAccessPolicy']>['mode'] = 'requireSignIn'
      const listeners = new Set<() => void>()
      const { connect, ready, wiring } = harness(
        registry,
        transport === 'relay'
          ? {
              transport: 'relay',
              relayHostId: 'AbCdEf0123_-xyZ9',
              relayDeviceId: phone.deviceId,
              basisConnId: 'basis',
              credentialKind: 'invite'
            }
          : { transport: 'direct' },
        undefined,
        {
          getMobileAccessPolicy: () => ({ mode }),
          onMobileAccessPolicyChanged: (fn) => {
            listeners.add(fn)
            return () => listeners.delete(fn)
          },
          verifyMobileAccessProof: async (proof, challenge) =>
            proof === `signed.${challenge}`
              ? {
                  mobileHostProof: 'host',
                  expiresAt: Date.now() + 90_000,
                  revalidate: async () => true
                }
              : null
        }
      )
      const bearer = { deviceToken: phone.token }
      expect(connect(() => bearer).reply.error.code).toBe('mobile_access_required')
      const issue = (hash: string) => ({
        ...bearer,
        mobileAccessProof: `signed.${Buffer.from(hash, 'base64').toString('base64url')}`
      })
      const accepted = connect(issue)
      expect(ready).toHaveLength(0)
      await vi.waitFor(() => expect(ready).toHaveLength(1))
      expect(JSON.parse(accepted.peer.openText(String(accepted.ws.sent[1]))!)).toMatchObject({
        type: 'e2ee_authenticated',
        mobileAccessVerified: true,
        mobileHostProof: 'host'
      })
      const replay = connect(() => issue(accepted.transcriptHashB64))
      await vi.waitFor(() =>
        expect(replay.ws.close).toHaveBeenCalledWith(4401, 'Enterprise sign-in required')
      )
      expect(ready).toHaveLength(1)
      mode = 'disabled'
      listeners.forEach((fn) => fn())
      expect(accepted.ws.terminate).toHaveBeenCalledOnce()
      expect(connect(issue).reply.error.code).toBe('mobile_access_disabled')
      expect(ready).toHaveLength(1)
      wiring.dispose()
    }
  )

  it('closes on the last authorized deadline even when cloud revalidation hangs', async () => {
    vi.useFakeTimers()
    const disconnect = vi.fn()
    const revalidate = vi.fn(() => new Promise<boolean>(() => {}))
    const access = new MobileSocketAccess(
      {
        getMobileAccessPolicy: () => ({ mode: 'requireSignIn' }),
        onMobileAccessPolicyChanged: () => () => {},
        verifyMobileAccessProof: async () => ({
          mobileHostProof: 'host',
          expiresAt: Date.now() + 90_000,
          revalidate
        })
      },
      disconnect
    )
    try {
      await expect(access.admit('proof', 'hash')).resolves.toMatchObject({ ok: true })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(revalidate).toHaveBeenCalledOnce()
      expect(disconnect).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(disconnect).toHaveBeenCalledOnce()
      expect(access.check()).toBe(false)
    } finally {
      access.dispose()
      vi.useRealTimers()
    }
  })

  it('blocks mobile key forks under disabled policy without affecting runtime clients', () => {
    const registry = freshRegistry()
    const phone = registry.addDevice('Phone', 'mobile')
    const desktopClient = registry.addDevice('Computer', 'runtime')
    const key = nacl.sign.keyPair()
    const fork = registry.forkDeviceKey(
      phone.deviceId,
      Buffer.from(key.publicKey).toString('base64'),
      'Phone'
    )
    const { connect, wiring } = harness(registry, undefined, undefined, {
      getMobileAccessPolicy: () => ({ mode: 'disabled' }),
      onMobileAccessPolicyChanged: () => () => {},
      verifyMobileAccessProof: async () => null
    })
    expect(
      connect((hash) => ({ deviceId: fork.deviceId, deviceProofB64: sign(key, 'auth', hash) }))
        .reply.error.code
    ).toBe('mobile_access_disabled')
    expect(connect(() => ({ deviceToken: desktopClient.token })).reply.type).toBe(
      'e2ee_authenticated'
    )
    wiring.dispose()
  })
})
