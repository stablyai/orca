import { expect, it, vi } from 'vitest'
import * as policy from '../../orca-profiles/cloud-auth/mobile-access-policy'
import { deriveRelayHostId } from '../mobile-cloud-relay/director/relay-http-client'
import { PushGatewayClient } from './push-gateway-client'
import { buildPushChallengeFixture, createPushHostKeypair } from './push-host-challenge-fixtures'

it('blocks offline delivery after a policy change during sign-in but allows removing registrations', async () => {
  const gatewayUrl = 'https://push.onorca.dev'
  const keypair = createPushHostKeypair()
  const hostFingerprint = deriveRelayHostId(keypair.publicKey)
  const now = 1_775_000_000_000
  vi.useFakeTimers({ toFake: ['Date'], now })
  const access = vi
    .spyOn(policy, 'getMobileAccessPolicy')
    .mockReturnValue({ mode: 'unrestricted', orgIds: [] })
  const paths: string[] = []
  const client = new PushGatewayClient({
    gatewayUrl,
    keypair,
    now: () => now,
    fetch: async (input) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname
      paths.push(path)
      if (path === '/v1/host/challenge') {
        access.mockReturnValue({ mode: 'requireSignIn', orgIds: ['team'] })
        const { challenge } = buildPushChallengeFixture({
          hostKeypair: keypair,
          gatewayOrigin: gatewayUrl,
          hostFingerprint,
          issuedAt: now
        })
        return Response.json(challenge)
      }
      return Response.json({
        sessionToken: 'session-1',
        expiresAt: now + 3_600_000,
        hostFingerprint
      })
    }
  })
  try {
    await expect(
      client.send({
        registrationIds: ['existing'],
        notification: {
          notificationEpoch: 'epoch',
          notificationSeq: 1,
          source: 'terminal-bell',
          agentState: null,
          title: 'Private',
          body: 'Message'
        }
      })
    ).resolves.toEqual({ ok: false, reason: 'rejected' })
    access.mockReturnValue({ mode: 'disabled', orgIds: [] })
    await expect(
      client.registerDevice({ deviceId: 'phone', platform: 'ios', token: 'token' })
    ).resolves.toEqual({ ok: false, reason: 'rejected' })
    await expect(client.deleteDevice('existing')).resolves.toBe(true)
    expect(paths).not.toContain('/v1/send')
    expect(paths).not.toContain('/v1/devices')
    expect(paths).toContain('/v1/devices/existing')
  } finally {
    vi.useRealTimers()
    access.mockRestore()
  }
})
