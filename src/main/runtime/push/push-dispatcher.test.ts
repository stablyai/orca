import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
import { PushDispatcher } from './push-dispatcher'
import type { PushGatewayClient, PushSendNotification } from './push-gateway-client'

describe('PushDispatcher', () => {
  const NOW = Date.UTC(2026, 0, 1)
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
  const pairedDevice = (
    deviceId: string,
    registrationId: string,
    tokenDigest: string,
    sound?: boolean
  ) => ({
    deviceId,
    pushRegistration: {
      registrationId,
      tokenDigest,
      filter: { onlyWhenDesktopAway: false, ...(sound === undefined ? {} : { sound }) },
      expiresAt: NOW + 60_000
    }
  })
  const turnEvent = (
    overrides: Partial<{
      title: string
      body: string
      emittedAt: number
      executionHost: `runtime:${string}`
      notificationSeq: number
    }> = {}
  ) => ({
    type: 'notification' as const,
    source: 'agent-task-complete' as const,
    title: 'Done',
    body: 'Agent finished',
    worktreeId: 'wt-1',
    emittedAt: NOW,
    desktopAway: true,
    notificationSeq: 1,
    notificationEpoch: 'epoch',
    ...overrides
  })
  const queuedClient = (sent: string[][]): Pick<PushGatewayClient, 'send'> => ({
    send: async ({ registrationIds }) => {
      sent.push([...registrationIds])
      return {
        ok: true,
        results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
      }
    }
  })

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
    const sent: PushSendNotification[] = []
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
    const notificationId = 'agent:repo-1%3A%3A%2FUsers%2Falice%2Fsecret-repo:pane-1:1767225600000'
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'secret-repo / feat-billing',
      body: 'Updated src/billing/invoice.ts and ran pnpm test',
      worktreeId: 'repo-1::/Users/alice/secret-repo',
      paneKey: 'pane-1',
      executionHost: 'runtime:env-1',
      notificationId,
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
    expect(JSON.stringify(sent[0])).not.toContain('secret-repo')
    expect(JSON.stringify(sent[0])).not.toContain('pane-1')

    // A dismiss push must carry the same opaque id so the phone clears the alert it matches.
    dispatcher.enqueue({
      type: 'dismiss',
      notificationId,
      notificationSeq: 2,
      notificationEpoch: 'epoch'
    })
    expect(sent).toHaveLength(2)
    expect(sent[0].notificationId).toBeDefined()
    expect(sent[1].notificationId).toBe(sent[0].notificationId)
    expect(JSON.stringify(sent[1])).not.toContain('secret-repo')
  })

  it('uses accurate redacted copy for needs-input agents and non-agent sources', () => {
    const sent: PushSendNotification[] = []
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
      agentState: 'waiting',
      title: 'secret-repo',
      body: 'Approve bash command?',
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })
    dispatcher.enqueue({
      type: 'notification',
      source: 'terminal-bell',
      title: 'secret-repo',
      body: 'Bell rang',
      desktopAway: true,
      notificationSeq: 2,
      notificationEpoch: 'epoch'
    })
    dispatcher.enqueue({
      type: 'notification',
      source: 'plugin',
      title: 'my-plugin: Alert',
      body: 'Secret details',
      desktopAway: true,
      notificationSeq: 3,
      notificationEpoch: 'epoch'
    })

    expect(
      sent.map((item) => ({ source: item.source, agentState: item.agentState, body: item.body }))
    ).toEqual([
      {
        source: 'agent-task-complete',
        agentState: 'needs-input',
        body: 'An agent needs your attention. Open Orca to view.'
      },
      {
        source: 'terminal-bell',
        agentState: null,
        body: 'New notification. Open Orca to view.'
      },
      {
        source: 'plugin',
        agentState: null,
        body: 'New notification. Open Orca to view.'
      }
    ])
  })

  it('shares the server retry outcome across mirroring desktops without canceling server retry', async () => {
    const serverSends: string[][] = []
    const desktop1Sends: string[][] = []
    const desktop2Sends: string[][] = []
    const retries: (() => void)[] = []
    let serverAttempt = 0
    const serverDevices = [
      pairedDevice('phone-shared', 'srv-shared', 'digest-shared'),
      pairedDevice('phone-server-only', 'srv-only', 'digest-server-only')
    ]
    const desktop1Devices = [
      pairedDevice('phone-shared', 'desk1-shared', 'digest-shared'),
      pairedDevice('phone-desktop-only', 'desk1-only', 'digest-desktop-only')
    ]
    const desktop2Devices = [pairedDevice('phone-shared', 'desk2-shared', 'digest-shared')]
    const server = new PushDispatcher({
      client: {
        send: async ({ registrationIds }) => {
          serverSends.push([...registrationIds])
          serverAttempt += 1
          return serverAttempt === 1
            ? { ok: false, reason: 'unreachable' }
            : {
                ok: true,
                results: registrationIds.map((registrationId) => ({
                  registrationId,
                  status: 'queued'
                }))
              }
        }
      },
      registry: { listDevices: () => serverDevices, setPushRegistration: () => true },
      scheduleRetry: (run) => retries.push(run)
    })
    const coverage = {
      ask: async (_host: string, request: Parameters<PushDispatcher['coveredTokenDigests']>[0]) =>
        new Set(await server.coveredTokenDigests(request))
    }
    const desktop1 = new PushDispatcher({
      // Even if desktop 1 fails to reach the gateway, server retry must still deliver to the shared phone.
      client: {
        send: async ({ registrationIds }) => {
          desktop1Sends.push([...registrationIds])
          return { ok: false, reason: 'rejected' }
        }
      },
      registry: { listDevices: () => desktop1Devices, setPushRegistration: () => true },
      coverage
    })
    const desktop2 = new PushDispatcher({
      client: queuedClient(desktop2Sends),
      registry: { listDevices: () => desktop2Devices, setPushRegistration: () => true },
      coverage
    })
    server.start()
    desktop1.start()
    desktop2.start()

    server.enqueue(turnEvent())
    await flush()
    expect(serverSends).toEqual([['srv-shared', 'srv-only']])
    expect(retries).toHaveLength(1)

    // Both mirrors query coverage while the server's single retry is pending; neither jumps ahead.
    desktop1.enqueue(turnEvent({ executionHost: 'runtime:env-1' }))
    desktop2.enqueue(turnEvent({ executionHost: 'runtime:env-1' }))
    await flush()
    expect(desktop1Sends).toEqual([])
    expect(desktop2Sends).toEqual([])

    // Server's retry succeeds: shared phone is delivered once by server, both mirrors skip it, desktop1-only still gets pushed.
    vi.setSystemTime(NOW + 2_000)
    retries.shift()?.()
    await flush()

    expect(serverSends).toEqual([
      ['srv-shared', 'srv-only'],
      ['srv-shared', 'srv-only']
    ])
    expect(desktop1Sends).toEqual([['desk1-only']])
    expect(desktop2Sends).toEqual([])
  })

  it('settles coverage as uncovered when server retry fails or server stops while retry is pending', async () => {
    const serverDevices = [pairedDevice('phone-shared', 'srv-shared', 'digest-shared')]
    const desktopDevices = [pairedDevice('phone-shared', 'desk-shared', 'digest-shared')]

    // Case 1: both attempt 0 and attempt 1 fail unreachable -> desktop falls back and delivers.
    const retriesA: (() => void)[] = []
    const desktopSendsA: string[][] = []
    const serverA = new PushDispatcher({
      client: { send: async () => ({ ok: false, reason: 'unreachable' }) },
      registry: { listDevices: () => serverDevices, setPushRegistration: () => true },
      scheduleRetry: (run) => retriesA.push(run)
    })
    const desktopA = new PushDispatcher({
      client: queuedClient(desktopSendsA),
      registry: { listDevices: () => desktopDevices, setPushRegistration: () => true },
      coverage: {
        ask: async (_host, request) => new Set(await serverA.coveredTokenDigests(request))
      }
    })
    serverA.start()
    desktopA.start()

    serverA.enqueue(turnEvent())
    await flush()
    desktopA.enqueue(turnEvent({ executionHost: 'runtime:env-1' }))
    await flush()
    expect(desktopSendsA).toEqual([])

    retriesA.shift()?.()
    await flush()
    expect(desktopSendsA).toEqual([['desk-shared']])

    // Case 2: server stops while retry is pending -> awaiting coverage settles immediately and stale timer sends nothing.
    const retriesB: (() => void)[] = []
    const serverSendsB: string[][] = []
    const desktopSendsB: string[][] = []
    const serverB = new PushDispatcher({
      client: {
        send: async ({ registrationIds }) => {
          serverSendsB.push([...registrationIds])
          return { ok: false, reason: 'unreachable' }
        }
      },
      registry: { listDevices: () => serverDevices, setPushRegistration: () => true },
      scheduleRetry: (run) => retriesB.push(run)
    })
    const desktopB = new PushDispatcher({
      client: queuedClient(desktopSendsB),
      registry: { listDevices: () => desktopDevices, setPushRegistration: () => true },
      coverage: {
        ask: async (_host, request) => new Set(await serverB.coveredTokenDigests(request))
      }
    })
    serverB.start()
    desktopB.start()

    serverB.enqueue(turnEvent())
    await flush()
    desktopB.enqueue(turnEvent({ executionHost: 'runtime:env-1' }))
    await flush()
    expect(desktopSendsB).toEqual([])

    serverB.stop()
    await flush()
    expect(desktopSendsB).toEqual([['desk-shared']])

    // Firing the stale timer after stop (even if restarted) must not send the canceled pre-stop retry.
    serverB.start()
    retriesB.shift()?.()
    await flush()
    expect(serverSendsB).toEqual([['srv-shared']])
  })

  it('keeps an earlier notification retrying across a newer cooldown window without polluting the newer slot', async () => {
    const serverDevices = [pairedDevice('phone-shared', 'srv-shared', 'digest-shared')]
    const desktopDevices = [pairedDevice('phone-shared', 'desk-shared', 'digest-shared')]
    const serverSends: { seq: number; ids: string[] }[] = []
    const desktopSends: { seq: number; ids: string[] }[] = []
    const retries: (() => void)[] = []
    let resolveA0!: (result: { ok: false; reason: 'unreachable' }) => void
    const server = new PushDispatcher({
      client: {
        send: ({ registrationIds, notification }) => {
          serverSends.push({ seq: notification.notificationSeq, ids: [...registrationIds] })
          if (notification.notificationSeq === 1 && serverSends.length === 1) {
            return new Promise((resolve) => {
              resolveA0 = resolve
            })
          }
          const status = notification.notificationSeq === 2 ? 'rate_limited' : 'queued'
          return Promise.resolve({
            ok: true,
            results: registrationIds.map((registrationId) => ({ registrationId, status }))
          })
        }
      },
      registry: { listDevices: () => serverDevices, setPushRegistration: () => true },
      scheduleRetry: (run) => retries.push(run)
    })
    const desktop = new PushDispatcher({
      client: {
        send: async ({ registrationIds, notification }) => {
          desktopSends.push({ seq: notification.notificationSeq, ids: [...registrationIds] })
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
          }
        }
      },
      registry: { listDevices: () => desktopDevices, setPushRegistration: () => true },
      coverage: {
        ask: async (_host, request) => new Set(await server.coveredTokenDigests(request))
      }
    })
    server.start()
    desktop.start()

    // 0ms: notification A starts; 3500ms: attempt 0 fails unreachable and schedules retry for 5500ms.
    server.enqueue(turnEvent({ title: 'Turn A', body: 'A finished', notificationSeq: 1 }))
    vi.setSystemTime(NOW + 3_500)
    resolveA0({ ok: false, reason: 'unreachable' })
    await flush()
    expect(retries).toHaveLength(1)

    // 5050ms: independent notification B takes a new slot and gets rate_limited.
    vi.setSystemTime(NOW + 5_050)
    server.enqueue(
      turnEvent({ title: 'Turn B', body: 'B finished', emittedAt: NOW + 5_050, notificationSeq: 2 })
    )
    await flush()

    // 5500ms: notification A's retry still runs and succeeds without marking B's slot as covered.
    vi.setSystemTime(NOW + 5_500)
    retries.shift()?.()
    await flush()
    expect(serverSends).toEqual([
      { seq: 1, ids: ['srv-shared'] },
      { seq: 2, ids: ['srv-shared'] },
      { seq: 1, ids: ['srv-shared'] }
    ])

    // 5600ms: desktop queries coverage for B and still delivers B because B was rate_limited.
    vi.setSystemTime(NOW + 5_600)
    desktop.enqueue(
      turnEvent({
        title: 'Turn B',
        body: 'B finished',
        executionHost: 'runtime:env-1',
        emittedAt: NOW + 5_600,
        notificationSeq: 2
      })
    )
    await flush()
    expect(desktopSends).toEqual([{ seq: 2, ids: ['desk-shared'] }])
  })

  it('retries standalone pushes and reports coverage for a succeeded retry within the cooldown window', async () => {
    const serverDevices = [pairedDevice('phone-shared', 'srv-shared', 'digest-shared')]
    const desktopDevices = [pairedDevice('phone-shared', 'desk-shared', 'digest-shared')]
    const serverSends: string[][] = []
    const desktopSends: string[][] = []
    const retries: (() => void)[] = []
    let serverAttempt = 0
    const server = new PushDispatcher({
      client: {
        send: async ({ registrationIds }) => {
          serverSends.push([...registrationIds])
          serverAttempt += 1
          return serverAttempt === 1
            ? { ok: false, reason: 'unreachable' }
            : {
                ok: true,
                results: registrationIds.map((registrationId) => ({
                  registrationId,
                  status: 'queued'
                }))
              }
        }
      },
      registry: { listDevices: () => serverDevices, setPushRegistration: () => true },
      scheduleRetry: (run) => retries.push(run)
    })
    const desktop = new PushDispatcher({
      client: queuedClient(desktopSends),
      registry: { listDevices: () => desktopDevices, setPushRegistration: () => true },
      coverage: {
        ask: async (_host, request) => new Set(await server.coveredTokenDigests(request))
      }
    })
    server.start()
    desktop.start()

    server.enqueue(turnEvent())
    await flush()

    // No desktop queried before the retry window; server retries and succeeds.
    vi.setSystemTime(NOW + 2_000)
    retries.shift()?.()
    await flush()
    expect(serverSends).toEqual([['srv-shared'], ['srv-shared']])

    // A coverage query within the cooldown window sees the succeeded retry and skips duplicating.
    vi.setSystemTime(NOW + 2_500)
    desktop.enqueue(turnEvent({ executionHost: 'runtime:env-1', emittedAt: NOW + 2_500 }))
    await flush()
    expect(desktopSends).toEqual([])
  })

  it('returns already-queued devices before the desktop RPC timeout when another sound batch retries slowly', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW })
    const serverDevices = [
      pairedDevice('phone-sound', 'srv-a', 'digest-a', true),
      pairedDevice('phone-silent', 'srv-b', 'digest-b', false)
    ]
    const desktopDevices = [
      pairedDevice('phone-sound', 'desk-a', 'digest-a', true),
      pairedDevice('phone-silent', 'desk-b', 'digest-b', false)
    ]
    const serverQueued: string[] = []
    const desktopQueued: string[] = []
    let resolveA!: (result: {
      ok: true
      results: { registrationId: string; status: 'queued' }[]
    }) => void
    let resolveB0!: (result: { ok: false; reason: 'unreachable' }) => void
    let resolveB1!: (result: {
      ok: true
      results: { registrationId: string; status: 'queued' }[]
    }) => void
    let bCalls = 0
    const server = new PushDispatcher({
      client: {
        send: ({ registrationIds }) =>
          new Promise((resolve) => {
            if (registrationIds.includes('srv-a')) {
              resolveA = (result) => {
                serverQueued.push('srv-a')
                resolve(result)
              }
              return
            }
            bCalls += 1
            if (bCalls === 1) {
              resolveB0 = resolve
              return
            }
            resolveB1 = (result) => {
              serverQueued.push('srv-b')
              resolve(result)
            }
          })
      },
      registry: { listDevices: () => serverDevices, setPushRegistration: () => true }
    })
    let answered = false
    const desktop = new PushDispatcher({
      client: {
        send: async ({ registrationIds }) => {
          desktopQueued.push(...registrationIds)
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
          }
        }
      },
      registry: { listDevices: () => desktopDevices, setPushRegistration: () => true },
      coverage: {
        ask: async (_host, request) => {
          const digests = await server.coveredTokenDigests(request)
          answered = true
          return new Set(digests)
        }
      }
    })
    server.start()
    desktop.start()

    // 0ms: server sends sound batch (A) and silent batch (B).
    server.enqueue(turnEvent())

    // 10ms: desktop queries coverage for both A and B.
    vi.advanceTimersByTime(10)
    await flush()
    desktop.enqueue(turnEvent({ executionHost: 'runtime:env-1', emittedAt: NOW + 10 }))
    await flush()

    // 30ms: sound device A is queued.
    vi.advanceTimersByTime(20)
    resolveA({ ok: true, results: [{ registrationId: 'srv-a', status: 'queued' }] })
    await flush()

    // 1800ms: silent device B fails unreachable and schedules its 2000ms retry for 3800ms.
    vi.advanceTimersByTime(1_770)
    resolveB0({ ok: false, reason: 'unreachable' })
    await flush()
    expect(desktopQueued).toEqual([])

    // 3509ms: still waiting for B; 3510ms: server wait budget (3500ms) returns ['digest-a'] before 4000ms RPC timeout.
    vi.advanceTimersByTime(1_709)
    await flush()
    expect(answered).toBe(false)
    expect(desktopQueued).toEqual([])

    vi.advanceTimersByTime(1)
    await flush()
    expect(answered).toBe(true)
    expect(serverQueued).toEqual(['srv-a'])
    expect(desktopQueued).toEqual(['desk-b'])

    // 3800ms: B's server retry fires (was not canceled); 4200ms: B's retry settles while A stays queued only once.
    vi.advanceTimersByTime(290)
    await flush()
    vi.advanceTimersByTime(400)
    resolveB1({ ok: true, results: [{ registrationId: 'srv-b', status: 'queued' }] })
    await flush()

    expect(serverQueued).toEqual(['srv-a', 'srv-b'])
    expect(desktopQueued).toEqual(['desk-b'])
  })
})
