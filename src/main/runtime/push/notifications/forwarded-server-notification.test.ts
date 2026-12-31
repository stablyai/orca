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

  it('excludes timestamp-free alerts from catch-up and stamps emittedAt on plugin notifications', async () => {
    const controller = new RuntimeMobileNotificationController()
    const dispatched: { emittedAt?: number }[] = []
    controller.onDispatched((event) => {
      if (event.type === 'notification') {
        dispatched.push({ emittedAt: event.emittedAt })
      }
    })
    await controller.dispatchPlugin({ pluginId: 'demo', title: 'Done', body: 'Ready' }, undefined)
    expect(typeof dispatched[0]?.emittedAt).toBe('number')

    const selected = selectReconnectCatchupEvents(
      [
        createNotificationWire({
          notificationSeq: 1,
          notificationId: 'no-timestamp',
          emittedAt: undefined
        }),
        createNotificationWire({
          notificationSeq: 2,
          notificationId: 'timestamped',
          emittedAt: NOW - 10_000
        })
      ],
      NOW
    )
    expect(selected.map((event) => event.notificationId)).toEqual(['timestamped'])
  })

  it('retires surviving persisted deliveries on startup seed and delivers late post-ready live frames', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-fwd-seed-reconcile-'))
    cleanups.push(() => removeTreeSync(dir))
    const controller = new RuntimeMobileNotificationController()
    controller.configureDismissalStore(dir)
    cleanups.push(() => controller.closeDismissals())

    // Simulate a delivery persisted before hub restart.
    controller.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Before restart',
      body: 'Still active on phone',
      executionHost: 'runtime:env-1',
      notificationId: '["runtime:env-1","surviving-1"]',
      emittedAt: NOW - 60_000,
      desktopAway: true
    })

    const emitted: { type: string; notificationId?: string }[] = []
    controller.onDispatched((event) => {
      emitted.push({ type: event.type, notificationId: event.notificationId })
    })

    const session = new RemoteNotificationStreamSession('env-1', controller, () => NOW)
    const seed = session.onReady('spoke-epoch-1')
    // Seed snapshot includes dismissal for surviving-1 and a post-ready alert (seq 11) whose live frame arrives late.
    session.completeMissedRead(
      seed.generation,
      [
        createNotificationWire({ notificationSeq: 9, notificationId: 'pre-startup-old' }),
        createDismissWire('surviving-1', 10),
        createNotificationWire({ notificationSeq: 11, notificationId: 'post-ready-late-frame' })
      ],
      'spoke-epoch-1'
    )
    expect(emitted).toEqual([
      { type: 'dismiss', notificationId: '["runtime:env-1","surviving-1"]' }
    ])

    // Late live frame for seq 11 arrives on the subscription socket after seed completed and is still delivered once.
    const lateLive = createNotificationWire({
      notificationSeq: 11,
      notificationId: 'post-ready-late-frame'
    })
    session.onLiveEvent(lateLive)
    session.onLiveEvent(lateLive)
    expect(emitted).toEqual([
      { type: 'dismiss', notificationId: '["runtime:env-1","surviving-1"]' },
      { type: 'notification', notificationId: '["runtime:env-1","post-ready-late-frame"]' }
    ])
  })

  it('preserves live bursts during pending seed/catchup, preserves live seed disconnect watermark, and retries transient catchup gaps', () => {
    const controller = new RuntimeMobileNotificationController()
    const emitted: string[] = []
    controller.onDispatched((event) => {
      if (event.notificationId) {
        emitted.push(`${event.type}:${event.notificationId}`)
      }
    })

    // 1) Disconnect during initial seed after live event 11 preserves event 11 and switches next connect to catchup.
    const seedDisconnectSession = new RemoteNotificationStreamSession(
      'env-1',
      controller,
      () => NOW
    )
    seedDisconnectSession.onReady('epoch-1')
    seedDisconnectSession.onLiveEvent(
      createNotificationWire({
        notificationEpoch: 'epoch-1',
        notificationSeq: 11,
        notificationId: 'live-11'
      })
    )
    seedDisconnectSession.onDisconnected()
    const afterDisconnect = seedDisconnectSession.onReady('epoch-1')
    expect(afterDisconnect).toMatchObject({ mode: 'catchup', epoch: 'epoch-1', lastSeenSeq: 11 })
    expect(emitted).toEqual(['notification:["runtime:env-1","live-11"]'])

    // 2) Transient catch-up read failure preserves pre-gap cursor while delivering live B, and retry recovers missed dismissal 2.
    emitted.length = 0
    const retrySession = new RemoteNotificationStreamSession('env-2', controller, () => NOW)
    const initialSeed = retrySession.onReady('epoch-a')
    retrySession.completeMissedRead(initialSeed.generation, [], 'epoch-a')
    retrySession.onLiveEvent(
      createNotificationWire({
        notificationEpoch: 'epoch-a',
        notificationSeq: 1,
        notificationId: 'alert-a'
      })
    )
    retrySession.onDisconnected()
    const catchup = retrySession.onReady('epoch-a')
    retrySession.onLiveEvent(
      createNotificationWire({
        notificationEpoch: 'epoch-a',
        notificationSeq: 3,
        notificationId: 'alert-b'
      })
    )
    const retryAction = retrySession.failMissedRead(catchup.generation, { retryable: true })
    expect(retryAction).toMatchObject({ mode: 'catchup', epoch: 'epoch-a', lastSeenSeq: 1 })
    retrySession.completeMissedRead(
      retryAction!.generation,
      [
        createDismissWire('alert-a', 2, 'epoch-a'),
        createNotificationWire({
          notificationEpoch: 'epoch-a',
          notificationSeq: 3,
          notificationId: 'alert-b'
        })
      ],
      'epoch-a'
    )
    expect(emitted).toEqual([
      'notification:["runtime:env-2","alert-a"]',
      'notification:["runtime:env-2","alert-b"]',
      'dismiss:["runtime:env-2","alert-a"]'
    ])

    // 3) >256 live events during pending seed are all delivered without eviction.
    emitted.length = 0
    const burstSession = new RemoteNotificationStreamSession('env-3', controller, () => NOW)
    const burstSeed = burstSession.onReady('epoch-burst')
    for (let seq = 1; seq <= 260; seq += 1) {
      burstSession.onLiveEvent(
        createNotificationWire({
          notificationEpoch: 'epoch-burst',
          notificationSeq: seq,
          notificationId: `burst-${seq}`
        })
      )
    }
    burstSession.completeMissedRead(burstSeed.generation, [], 'epoch-burst')
    expect(emitted).toHaveLength(260)
    expect(emitted[0]).toBe('notification:["runtime:env-3","burst-1"]')
    expect(emitted[259]).toBe('notification:["runtime:env-3","burst-260"]')
  })

  it('keeps dismissal context, protects reused IDs from older dismissals, and dedupes >1024 gap events across interrupted catch-up', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-fwd-gap-order-'))
    cleanups.push(() => removeTreeSync(dir))
    const controller = new RuntimeMobileNotificationController()
    controller.configureDismissalStore(dir)
    cleanups.push(() => controller.closeDismissals())

    const emitted: string[] = []
    controller.onDispatched((event) => {
      if (event.notificationId) {
        emitted.push(`${event.type}:${event.notificationId}`)
      }
    })

    // 1) Interrupted catch-up preserves live dismissal A/3 so reconnecting does not replay A/2.
    const session = new RemoteNotificationStreamSession('env-gap', controller, () => NOW)
    const seed = session.onReady('epoch-1')
    session.completeMissedRead(seed.generation, [], 'epoch-1')
    session.onLiveEvent(
      createNotificationWire({
        notificationEpoch: 'epoch-1',
        notificationSeq: 1,
        notificationId: 'baseline'
      })
    )
    emitted.length = 0
    session.onDisconnected()
    session.onReady('epoch-1')
    session.onLiveEvent(createDismissWire('alert-a', 3, 'epoch-1'))
    session.onDisconnected()
    const secondCatchup = session.onReady('epoch-1')
    session.completeMissedRead(
      secondCatchup.generation,
      [
        createNotificationWire({
          notificationEpoch: 'epoch-1',
          notificationSeq: 2,
          notificationId: 'alert-a'
        }),
        createDismissWire('alert-a', 3, 'epoch-1')
      ],
      'epoch-1'
    )
    expect(emitted).toEqual([])

    // 2) Historical dismissal at seq 2 must not retire a newer live alert reusing ID 'reused' at seq 3 (seed & catchup).
    emitted.length = 0
    const reusedSeedSession = new RemoteNotificationStreamSession(
      'env-reused',
      controller,
      () => NOW
    )
    const reusedSeed = reusedSeedSession.onReady('epoch-r')
    reusedSeedSession.onLiveEvent(
      createNotificationWire({
        notificationEpoch: 'epoch-r',
        notificationSeq: 3,
        notificationId: 'reused'
      })
    )
    reusedSeedSession.completeMissedRead(
      reusedSeed.generation,
      [createDismissWire('reused', 2, 'epoch-r')],
      'epoch-r'
    )
    expect(emitted).toEqual(['notification:["runtime:env-reused","reused"]'])

    emitted.length = 0
    reusedSeedSession.onDisconnected()
    const reusedCatchup = reusedSeedSession.onReady('epoch-r')
    reusedSeedSession.onLiveEvent(
      createNotificationWire({
        notificationEpoch: 'epoch-r',
        notificationSeq: 5,
        notificationId: 'reused-2'
      })
    )
    reusedSeedSession.completeMissedRead(
      reusedCatchup.generation,
      [createDismissWire('reused-2', 4, 'epoch-r')],
      'epoch-r'
    )
    expect(emitted).toEqual(['notification:["runtime:env-reused","reused-2"]'])

    // 3) >1,024 live alerts during an interrupted catch-up are still deduped on the next catch-up.
    emitted.length = 0
    const largeGapSession = new RemoteNotificationStreamSession('env-big', controller, () => NOW)
    const bigSeed = largeGapSession.onReady('epoch-big')
    largeGapSession.completeMissedRead(bigSeed.generation, [], 'epoch-big')
    largeGapSession.onLiveEvent(
      createNotificationWire({
        notificationEpoch: 'epoch-big',
        notificationSeq: 1,
        notificationId: 'big-start'
      })
    )
    largeGapSession.onDisconnected()
    largeGapSession.onReady('epoch-big')
    for (let seq = 10; seq <= 1100; seq += 1) {
      largeGapSession.onLiveEvent(
        createNotificationWire({
          notificationEpoch: 'epoch-big',
          notificationSeq: seq,
          notificationId: `big-${seq}`
        })
      )
    }
    emitted.length = 0
    largeGapSession.onDisconnected()
    const resumedBigCatchup = largeGapSession.onReady('epoch-big')
    largeGapSession.completeMissedRead(
      resumedBigCatchup.generation,
      [
        createNotificationWire({
          notificationEpoch: 'epoch-big',
          notificationSeq: 1099,
          notificationId: 'big-1099'
        }),
        createNotificationWire({
          notificationEpoch: 'epoch-big',
          notificationSeq: 1100,
          notificationId: 'big-1100'
        })
      ],
      'epoch-big'
    )
    expect(emitted).toEqual([])

    // 4) After an interrupted catch-up on E1, a spoke restart to E2 must not let stale E1 live watermarks suppress E2 dismissals or alerts.
    emitted.length = 0
    const epochRestartSession = new RemoteNotificationStreamSession('env-ep', controller, () => NOW)
    const epSeed = epochRestartSession.onReady('E1')
    epochRestartSession.completeMissedRead(epSeed.generation, [], 'E1')
    epochRestartSession.onDisconnected()
    epochRestartSession.onReady('E1')
    epochRestartSession.onLiveEvent(
      createNotificationWire({
        notificationEpoch: 'E1',
        notificationSeq: 3,
        notificationId: 'alert-ep'
      })
    )
    emitted.length = 0
    epochRestartSession.onDisconnected()
    const e2Catchup = epochRestartSession.onReady('E2')
    epochRestartSession.completeMissedRead(
      e2Catchup.generation,
      [createDismissWire('alert-ep', 1, 'E2')],
      'E2'
    )
    expect(emitted).toEqual(['dismiss:["runtime:env-ep","alert-ep"]'])
  })
})
