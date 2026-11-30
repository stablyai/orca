import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
import { PushBadgeSync } from './push-badge-sync'
import { mobilePushTokenDigest } from './push-token-digest'

afterEach(() => {
  vi.useRealTimers()
})

describe('PushBadgeSync', () => {
  it('sends one badge per phone token and resends when a live registration is replaced', async () => {
    vi.useFakeTimers()
    const later = Date.now() + 60_000
    const iosInput = {
      deviceId: 'phone-tailscale',
      platform: 'ios',
      token: 'phone',
      filter: { badge: true }
    } as const
    const registration = (registrationId: string, expiresAt: number): MobilePushRegistration => ({
      registrationId,
      filter: { badge: true },
      expiresAt,
      tokenDigest: mobilePushTokenDigest(iosInput)
    })
    let devices = [
      { deviceId: 'phone-lan', pushRegistration: registration('lan', later) },
      { deviceId: 'phone-tailscale', pushRegistration: registration('tailscale', later + 1) }
    ]
    const sent: string[][] = []
    const sync = new PushBadgeSync({
      client: {
        send: async ({ registrationIds }) => {
          sent.push([...registrationIds])
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({
              registrationId,
              status: 'queued'
            }))
          }
        }
      },
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      runtime: {
        botItems: {
          needsYouCounts: async (now) => ({ counts: { 'bot-1': 3 }, othersLast: {}, at: now })
        }
      }
    })

    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual([['tailscale']])

    sync.noteRegistered('tailscale', iosInput, registration('tailscale', later))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual([['tailscale']])

    sync.noteRegistered('tailscale', iosInput, registration('tailscale', Date.now() - 1))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual([['tailscale'], ['tailscale']])

    devices = devices.filter((device) => device.deviceId !== 'phone-tailscale')
    sync.request()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual([['tailscale'], ['tailscale'], ['lan']])
    sync.stop()
  })
})
