import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { PushDispatcher } from '../push-dispatcher'
import type { PushGatewayClient, PushSendNotification } from '../push-gateway-client'
import {
  parseRemoteNotificationEvent,
  RECONNECT_CATCHUP_MAX_AGE_MS,
  RECONNECT_CATCHUP_MAX_NOTIFICATIONS,
  RemoteNotificationStreamSession,
  selectReconnectCatchupEvents
} from './forwarded-server-notification'
import { RuntimeMobileNotificationController } from './runtime-mobile-notification-controller'

const NOW = Date.UTC(2026, 6, 1, 12, 0, 0)

function createNotificationWire(
  overrides: Partial<Record<string, unknown>> = {}
): NonNullable<ReturnType<typeof parseRemoteNotificationEvent>> {
  const parsed = parseRemoteNotificationEvent({
    type: 'notification',
    source: 'agent-task-complete',
    title: 'Agent finished',
    body: 'Build passed',
    worktreeId: 'wt-1',
    paneKey: 'tab-1:leaf-1',
    agentState: 'done',
    notificationId: 'agent-done:wt-1:tab-1:leaf-1',
    notificationEpoch: 'spoke-epoch-1',
    notificationSeq: 1,
    emittedAt: NOW,
    desktopAway: true,
    ...overrides
  })
  if (!parsed) {
    throw new Error('Expected valid notification wire event')
  }
  return parsed
}

function createDismissWire(
  notificationId: string,
  notificationSeq: number,
  notificationEpoch = 'spoke-epoch-1'
): NonNullable<ReturnType<typeof parseRemoteNotificationEvent>> {
  const parsed = parseRemoteNotificationEvent({
    type: 'dismiss',
    notificationId,
    notificationSeq,
    notificationEpoch
  })
  if (!parsed) {
    throw new Error('Expected valid dismiss wire event')
  }
  return parsed
}

describe('forwarded-server-notification', () => {
  const cleanups: (() => Promise<void> | void)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  })

  it('drops mirrored copies, wrapped forwarded IDs, and test notifications while wrapping originated events', () => {
    const controller = new RuntimeMobileNotificationController()
    const dispatched: unknown[] = []
    controller.onDispatched((event) => dispatched.push(event))

    const session = new RemoteNotificationStreamSession('env-alpha', controller, () => NOW)
    const seed = session.onReady('spoke-epoch-1')
    session.completeMissedRead(seed.generation, [], 'spoke-epoch-1')

    session.onLiveEvent(
      createNotificationWire({
        notificationSeq: 1,
        executionHost: 'runtime:env-beta',
        notificationId: 'agent-done:from-beta'
      })
    )
    session.onLiveEvent(
      createNotificationWire({
        notificationSeq: 2,
        executionHost: undefined,
        notificationId: '["runtime:env-beta","agent-done:from-beta"]'
      })
    )
    session.onLiveEvent(createDismissWire('["runtime:env-beta","agent-done:from-beta"]', 3))
    expect(
      parseRemoteNotificationEvent({
        type: 'notification',
        source: 'test',
        title: 'Test',
        body: 'Test'
      })
    ).toBeNull()

    session.onLiveEvent(
      createNotificationWire({
        notificationSeq: 4,
        notificationId: 'agent-done:local-on-alpha'
      })
    )

    expect(dispatched).toHaveLength(1)
    expect(dispatched[0]).toMatchObject({
      type: 'notification',
      executionHost: 'runtime:env-alpha',
      notificationId: '["runtime:env-alpha","agent-done:local-on-alpha"]',
      title: 'Agent finished',
      body: 'Build passed',
      worktreeId: 'wt-1',
      paneKey: 'tab-1:leaf-1',
      desktopAway: true
    })
  })

  it('preserves the originating host desktopAway verdict on headless hosts instead of treating them as always away', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    cleanups.push(() => {
      vi.useRealTimers()
    })

    const controller = new RuntimeMobileNotificationController()
    const sent: { registrationIds: string[]; notification: PushSendNotification }[] = []
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds, notification }) => {
        sent.push({ registrationIds: [...registrationIds], notification })
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    }
    const devices = [
      {
        deviceId: 'phone-away-only',
        pushRegistration: {
          registrationId: 'reg-away-only',
          tokenDigest: 'digest-away-only',
          filter: { onlyWhenDesktopAway: true },
          expiresAt: NOW + 60_000
        }
      },
      {
        deviceId: 'phone-always',
        pushRegistration: {
          registrationId: 'reg-always',
          tokenDigest: 'digest-always',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      deliveryMode: 'full'
    })
    dispatcher.start()
    const unsubscribe = controller.onDispatched((event) => dispatcher.enqueue(event))
    cleanups.push(() => {
      unsubscribe()
      dispatcher.stop()
    })

    const session = new RemoteNotificationStreamSession('env-desktop', controller, () => NOW)
    const seed = session.onReady('spoke-epoch-1')
    session.completeMissedRead(seed.generation, [], 'spoke-epoch-1')

    session.onLiveEvent(
      createNotificationWire({
        notificationSeq: 1,
        notificationId: 'agent-done:active-desktop',
        worktreeId: 'wt-active',
        desktopAway: false
      })
    )
    session.onLiveEvent(
      createNotificationWire({
        notificationSeq: 2,
        notificationId: 'agent-done:idle-desktop',
        worktreeId: 'wt-idle',
        desktopAway: true
      })
    )

    expect(sent).toHaveLength(2)
    expect(sent[0]).toMatchObject({
      registrationIds: ['reg-always'],
      notification: {
        executionHost: 'runtime:env-desktop',
        notificationId: '["runtime:env-desktop","agent-done:active-desktop"]'
      }
    })
    expect(sent[1]).toMatchObject({
      registrationIds: ['reg-away-only', 'reg-always'],
      notification: {
        executionHost: 'runtime:env-desktop',
        notificationId: '["runtime:env-desktop","agent-done:idle-desktop"]'
      }
    })
  })

  it('retires previously forwarded notifications on dismiss and ignores unforwarded dismissals', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-fwd-dismiss-'))
    cleanups.push(() => removeTreeSync(dir))
    const controller = new RuntimeMobileNotificationController()
    controller.configureDismissalStore(dir)
    cleanups.push(() => controller.closeDismissals())

    const emitted: {
      type: string
      notificationId?: string
      notificationSeq?: number
      notificationEpoch?: string
      dismissedDelivery?: {
        notificationId: string
        notificationSeq: number
        notificationEpoch: string
      }
    }[] = []
    controller.onDispatched((event) => emitted.push(event))

    const session = new RemoteNotificationStreamSession('env-1', controller, () => NOW)
    const seed = session.onReady('spoke-epoch-1')
    session.completeMissedRead(seed.generation, [], 'spoke-epoch-1')

    session.onLiveEvent(createDismissWire('never-forwarded', 1))
    expect(emitted).toEqual([])

    session.onLiveEvent(
      createNotificationWire({
        notificationSeq: 2,
        notificationId: 'turn-42'
      })
    )
    session.onLiveEvent(createDismissWire('turn-42', 3))

    expect(emitted).toHaveLength(2)
    expect(emitted[0]).toMatchObject({
      type: 'notification',
      notificationId: '["runtime:env-1","turn-42"]'
    })
    expect(emitted[1]).toMatchObject({
      type: 'dismiss',
      notificationId: '["runtime:env-1","turn-42"]',
      dismissedDelivery: {
        notificationId: '["runtime:env-1","turn-42"]',
        notificationEpoch: emitted[0]!.notificationEpoch,
        notificationSeq: emitted[0]!.notificationSeq
      }
    })
  })

  it('suppresses pre-startup history while still delivering live events that arrive during initial seed', () => {
    const controller = new RuntimeMobileNotificationController()
    const dispatched: string[] = []
    controller.onDispatched((event) => {
      if (event.type === 'notification' && event.notificationId) {
        dispatched.push(event.notificationId)
      }
    })

    const session = new RemoteNotificationStreamSession('env-1', controller, () => NOW)
    const seed = session.onReady('spoke-epoch-1')
    expect(seed.mode).toBe('seed')

    // Live seq 11 arrives after ready, before the seed getMissedSince call resolves.
    session.onLiveEvent(
      createNotificationWire({
        notificationSeq: 11,
        notificationId: 'live-after-startup'
      })
    )
    // Server returns both pre-startup seq 1..10 and live seq 11 in the seed snapshot.
    session.completeMissedRead(
      seed.generation,
      [
        createNotificationWire({ notificationSeq: 9, notificationId: 'old-9' }),
        createNotificationWire({ notificationSeq: 10, notificationId: 'old-10' }),
        createNotificationWire({ notificationSeq: 11, notificationId: 'live-after-startup' })
      ],
      'spoke-epoch-1'
    )

    expect(dispatched).toEqual(['["runtime:env-1","live-after-startup"]'])

    // A later reconnect asks only for events after seq 11, never replaying pre-startup history.
    session.onDisconnected()
    const catchup = session.onReady('spoke-epoch-1')
    expect(catchup).toMatchObject({
      mode: 'catchup',
      epoch: 'spoke-epoch-1',
      lastSeenSeq: 11
    })
  })

  it('replays only recent undismissed notifications (capped) plus all dismissals after reconnect', () => {
    const staleAt = NOW - RECONNECT_CATCHUP_MAX_AGE_MS - 1_000
    const recentAt = NOW - 30_000
    const missed = [
      createNotificationWire({ notificationSeq: 2, notificationId: 'stale', emittedAt: staleAt }),
      createNotificationWire({
        notificationSeq: 3,
        notificationId: 'read-offline',
        emittedAt: recentAt
      }),
      createDismissWire('read-offline', 4),
      createDismissWire('pushed-before-drop', 5),
      createNotificationWire({
        notificationSeq: 6,
        notificationId: 'mirrored-copy',
        executionHost: 'runtime:other',
        emittedAt: recentAt
      }),
      ...Array.from({ length: RECONNECT_CATCHUP_MAX_NOTIFICATIONS + 2 }, (_, idx) =>
        createNotificationWire({
          notificationSeq: 7 + idx,
          notificationId: `recent-${idx + 1}`,
          emittedAt: recentAt + idx * 1_000
        })
      )
    ]

    const selected = selectReconnectCatchupEvents(missed, NOW)
    expect(selected.map((event) => `${event.type}:${event.notificationId}`)).toEqual([
      'dismiss:read-offline',
      'dismiss:pushed-before-drop',
      'notification:recent-3',
      'notification:recent-4',
      'notification:recent-5',
      'notification:recent-6',
      'notification:recent-7'
    ])

    // Verify cross-epoch restart catch-up advances watermark and skips stale pre-reconnect bursts.
    const controller = new RuntimeMobileNotificationController()
    const ids: string[] = []
    controller.onDispatched((event) => {
      if (event.type === 'notification' && event.notificationId) {
        ids.push(event.notificationId)
      }
    })
    const session = new RemoteNotificationStreamSession('env-1', controller, () => NOW)
    const seed = session.onReady('epoch-1')
    session.completeMissedRead(
      seed.generation,
      [
        createNotificationWire({
          notificationEpoch: 'epoch-1',
          notificationSeq: 10,
          notificationId: 'before-start'
        })
      ],
      'epoch-1'
    )

    session.onDisconnected()
    const catchup = session.onReady('epoch-2')
    expect(catchup).toMatchObject({ mode: 'catchup', epoch: 'epoch-1', lastSeenSeq: 10 })
    session.completeMissedRead(
      catchup.generation,
      [
        createNotificationWire({
          notificationEpoch: 'epoch-2',
          notificationSeq: 1,
          notificationId: 'too-old-after-restart',
          emittedAt: staleAt
        }),
        createNotificationWire({
          notificationEpoch: 'epoch-2',
          notificationSeq: 2,
          notificationId: 'fresh-after-restart',
          emittedAt: recentAt
        })
      ],
      'epoch-2'
    )
    expect(ids).toEqual(['["runtime:env-1","fresh-after-restart"]'])

    // Duplicate delivery of seq 2 on the new epoch is ignored.
    session.onLiveEvent(
      createNotificationWire({
        notificationEpoch: 'epoch-2',
        notificationSeq: 2,
        notificationId: 'fresh-after-restart',
        emittedAt: recentAt
      })
    )
    expect(ids).toEqual(['["runtime:env-1","fresh-after-restart"]'])
  })
})
