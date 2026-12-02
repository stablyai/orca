import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
import { PushDispatcher } from './push-dispatcher'
import type { PushGatewayClient } from './push-gateway-client'

describe('PushDispatcher', () => {
  const NOW = Date.UTC(2026, 0, 1)
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('pushes each phone token once, through its newest registration', () => {
    const later = NOW + 60_000
    const registration = (
      registrationId: string,
      tokenDigest: string | undefined,
      expiresAt: number,
      onlyWhenDesktopAway = false
    ): MobilePushRegistration => ({
      registrationId,
      filter: { onlyWhenDesktopAway },
      expiresAt,
      ...(tokenDigest ? { tokenDigest } : {})
    })
    const devices = [
      { deviceId: 'phone-lan', pushRegistration: registration('lan', 'phone', later) },
      {
        deviceId: 'phone-tailscale',
        pushRegistration: registration('tailscale', 'phone', later + 1)
      },
      { deviceId: 'tablet', pushRegistration: registration('tablet', 'tablet', later) },
      { deviceId: 'legacy-1', pushRegistration: registration('legacy-1', undefined, later) },
      { deviceId: 'legacy-2', pushRegistration: registration('legacy-2', undefined, later) },
      // The phone's newest filter turned off pushes while the desktop is in use.
      { deviceId: 'watch-old', pushRegistration: registration('watch-old', 'watch', later) },
      {
        deviceId: 'watch-new',
        pushRegistration: registration('watch-new', 'watch', later + 1, true)
      }
    ]
    const sent: string[] = []
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds }) => {
        sent.push(...registrationIds)
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    }
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true }
    })
    dispatcher.start()
    const notification = { notificationSeq: 1, notificationEpoch: 'epoch' }

    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Done',
      body: 'Agent finished',
      emittedAt: NOW,
      desktopAway: false,
      ...notification
    })
    expect(sent.sort()).toEqual(['legacy-1', 'legacy-2', 'tablet', 'tailscale'])

    sent.length = 0
    dispatcher.enqueue({ type: 'dismiss', notificationId: 'n', ...notification })
    expect(sent.sort()).toEqual(['legacy-1', 'legacy-2', 'tablet', 'tailscale', 'watch-new'])
  })

  it('strips repo/branch names, agent output, and worktree paths in redacted delivery mode', () => {
    const sent: unknown[] = []
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds, notification }) => {
        sent.push(notification)
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    }
    const devices = [
      {
        deviceId: 'phone-1',
        pushRegistration: {
          registrationId: 'reg-1',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      deliveryMode: 'redacted'
    })
    dispatcher.start()
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'secret-repo / feat-billing',
      body: 'Updated src/billing/invoice.ts and ran pnpm test',
      worktreeId: 'repo-1::/Users/alice/secret-repo',
      paneKey: 'pane-1',
      executionHost: 'runtime:env-1',
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      title: 'Orca',
      body: 'An agent finished. Open Orca to view.'
    })
    expect(sent[0]).not.toHaveProperty('worktreeId')
    expect(sent[0]).not.toHaveProperty('paneKey')
    expect(sent[0]).not.toHaveProperty('executionHost')
  })
})
