import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
import type { MobileNotificationEvent } from './notifications/runtime-mobile-notification-controller'
import { PushDispatcher } from './push-dispatcher'
import type { PushGatewayClient, PushSendNotification } from './push-gateway-client'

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

  it.each([
    ['redacted', 'agent:repo-1%3A%3A%2FUsers%2Falice%2Fsecret-repo:pane-1:1767225600000'],
    ['full', 'agent-attention:local%00%00new:retry:question:q1'],
    ['disabled', 'agent-attention:local%00%00new:retry:question:q1']
  ] as const)('redacts private payloads in %s mode', (deliveryMode, notificationId) => {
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
      deliveryMode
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
      notificationId,
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })

    if (deliveryMode === 'disabled') {
      expect(sent).toEqual([])
      return
    }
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
    expect(sent[0].notificationId).toBe(
      {
        full: 'redacted:8de07c5fe31c02e29fe5f12b80c26b6fcd38b810bd5b0065f9c5f3fc89701f04',
        redacted: 'redacted:89b049fefa1d82e192d8ce12945a61cd4cd66fb86da223f77e1f3a6609147bd5'
      }[deliveryMode]
    )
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

  it('reports a phone covered when the gateway takes the push on its retry', async () => {
    const devices = [
      {
        deviceId: 'phone',
        pushRegistration: {
          registrationId: 'reg',
          tokenDigest: 'digest',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    let sends = 0
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds }) =>
        ++sends === 1
          ? { ok: false, reason: 'unreachable' }
          : {
              ok: true,
              results: registrationIds.map((registrationId) => ({
                registrationId,
                status: 'queued'
              }))
            }
    }
    let retry: (() => void) | undefined
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      scheduleRetry: (run) => {
        retry = run
      }
    })
    dispatcher.start()
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Done',
      body: 'Agent finished',
      worktreeId: 'wt',
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })
    // A mirroring desktop asks while the first send has failed and the retry is pending.
    const covered = dispatcher.coveredTokenDigests({ subject: 'wt', tokenDigests: ['digest'] })
    await vi.waitFor(() => expect(retry).toBeDefined())
    retry!()
    expect(await covered).toEqual(['digest'])
    expect(sends).toBe(2)
  })

  it('forwards once across two mirroring desktops when the execution host push fails', async () => {
    const phoneDevice = (registrationId: string) => [
      {
        deviceId: 'phone',
        pushRegistration: {
          registrationId,
          tokenDigest: 'digest',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const hostDevices = phoneDevice('reg-host')
    const devicesA = phoneDevice('reg-a')
    const devicesB = phoneDevice('reg-b')
    let hostAttempts = 0
    let retry: (() => void) | undefined
    const host = new PushDispatcher({
      client: {
        send: async () => {
          hostAttempts++
          return { ok: false, reason: 'unreachable' }
        }
      },
      registry: { listDevices: () => hostDevices, setPushRegistration: () => true },
      scheduleRetry: (run) => {
        retry = run
      }
    })
    const sentA: string[] = []
    const sentB: string[] = []
    const queuedClient = (bucket: string[]): Pick<PushGatewayClient, 'send'> => ({
      send: async ({ registrationIds }) => {
        bucket.push(...registrationIds)
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    })
    const pendingAsks: Promise<ReadonlySet<string>>[] = []
    const coverage = {
      ask: (_host: string, req: { subject: string; tokenDigests: string[] }) => {
        const pending = host.coveredTokenDigests(req).then((list) => new Set(list))
        pendingAsks.push(pending)
        return pending
      }
    }
    const desktopA = new PushDispatcher({
      client: queuedClient(sentA),
      registry: { listDevices: () => devicesA, setPushRegistration: () => true },
      coverage
    })
    const desktopB = new PushDispatcher({
      client: queuedClient(sentB),
      registry: { listDevices: () => devicesB, setPushRegistration: () => true },
      coverage
    })
    host.start()
    desktopA.start()
    desktopB.start()

    const baseEvent: MobileNotificationEvent = {
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Done',
      body: 'Agent finished',
      worktreeId: 'wt',
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    }
    host.enqueue(baseEvent)
    desktopA.enqueue({ ...baseEvent, executionHost: 'runtime:host' })
    desktopB.enqueue({ ...baseEvent, executionHost: 'runtime:host' })

    await vi.waitFor(() => expect(retry).toBeDefined())
    retry!()
    await Promise.all(pendingAsks)
    await vi.waitFor(() => expect(sentA.length + sentB.length).toBeGreaterThanOrEqual(1))

    expect(hostAttempts).toBe(2)
    expect(sentA.length + sentB.length).toBe(1)
  })

  it('forwards once across two mirroring desktops when the execution host has push disabled', async () => {
    const phoneDevice = (registrationId: string) => [
      {
        deviceId: 'phone',
        pushRegistration: {
          registrationId,
          tokenDigest: 'digest',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const hostDevices = phoneDevice('reg-host')
    const devicesA = phoneDevice('reg-a')
    const devicesB = phoneDevice('reg-b')
    const host = new PushDispatcher({
      client: {
        send: async () => ({ ok: false, reason: 'unreachable' })
      },
      registry: { listDevices: () => hostDevices, setPushRegistration: () => true },
      deliveryMode: 'disabled'
    })
    const sentA: string[] = []
    const sentB: string[] = []
    const queuedClient = (bucket: string[]): Pick<PushGatewayClient, 'send'> => ({
      send: async ({ registrationIds }) => {
        bucket.push(...registrationIds)
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    })
    const pendingAsks: Promise<ReadonlySet<string>>[] = []
    const coverage = {
      ask: (_host: string, req: { subject: string; tokenDigests: string[] }) => {
        const pending = host.coveredTokenDigests(req).then((list) => new Set(list))
        pendingAsks.push(pending)
        return pending
      }
    }
    const desktopA = new PushDispatcher({
      client: queuedClient(sentA),
      registry: { listDevices: () => devicesA, setPushRegistration: () => true },
      coverage
    })
    const desktopB = new PushDispatcher({
      client: queuedClient(sentB),
      registry: { listDevices: () => devicesB, setPushRegistration: () => true },
      coverage
    })
    host.start()
    desktopA.start()
    desktopB.start()

    const mirroredEvent: MobileNotificationEvent = {
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Done',
      body: 'Agent finished',
      worktreeId: 'wt',
      executionHost: 'runtime:host',
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    }
    desktopA.enqueue(mirroredEvent)
    desktopB.enqueue(mirroredEvent)

    await Promise.all(pendingAsks)
    await vi.waitFor(() => expect(sentA.length + sentB.length).toBeGreaterThanOrEqual(1))

    expect(sentA.length + sentB.length).toBe(1)
  })

  it('skips coverage ask when a mirroring desktop will drop the alert as non-alerting or locally cooled down', async () => {
    const phoneDevice = (registrationId: string) => [
      {
        deviceId: 'phone',
        pushRegistration: {
          registrationId,
          tokenDigest: 'digest',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const host = new PushDispatcher({
      client: {
        send: async () => ({ ok: false, reason: 'unreachable' })
      },
      registry: { listDevices: () => [], setPushRegistration: () => true }
    })
    const sentA: string[] = []
    const sentB: string[] = []
    const queuedClient = (bucket: string[]): Pick<PushGatewayClient, 'send'> => ({
      send: async ({ registrationIds }) => {
        bucket.push(...registrationIds)
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    })
    const askA = vi.fn((_host: string, req: { subject: string; tokenDigests: string[] }) =>
      host.coveredTokenDigests(req).then((list) => new Set(list))
    )
    const pendingB: Promise<ReadonlySet<string>>[] = []
    const askB = vi.fn((_host: string, req: { subject: string; tokenDigests: string[] }) => {
      const pending = host.coveredTokenDigests(req).then((list) => new Set(list))
      pendingB.push(pending)
      return pending
    })
    const devicesA = phoneDevice('reg-a')
    const devicesB = phoneDevice('reg-b')
    const desktopA = new PushDispatcher({
      client: queuedClient(sentA),
      registry: { listDevices: () => devicesA, setPushRegistration: () => true },
      coverage: { ask: askA }
    })
    const desktopB = new PushDispatcher({
      client: queuedClient(sentB),
      registry: { listDevices: () => devicesB, setPushRegistration: () => true },
      coverage: { ask: askB }
    })
    host.start()
    desktopA.start()
    desktopB.start()

    // Non-alerting state: mobilePushAlertContent returns null, so desktopA must not ask or steal the claim.
    desktopA.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      agentState: 'working',
      title: 'Working',
      body: 'Still running',
      worktreeId: 'wt-non-alert',
      executionHost: 'runtime:host',
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })
    desktopB.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      agentState: 'finished',
      title: 'Done',
      body: 'Agent finished',
      worktreeId: 'wt-non-alert',
      executionHost: 'runtime:host',
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 2,
      notificationEpoch: 'epoch'
    })

    await Promise.all(pendingB)
    await vi.waitFor(() => expect(sentB).toHaveLength(1))
    expect(askA).not.toHaveBeenCalled()
    expect(sentA).toHaveLength(0)

    // Local cooldown on desktopA: a mirrored event for the same subject must not ask or steal the claim from desktopB.
    desktopA.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Local',
      body: 'Already pushed locally',
      worktreeId: 'wt-cooldown',
      emittedAt: NOW,
      desktopAway: true,
      notificationSeq: 3,
      notificationEpoch: 'epoch'
    })
    expect(sentA).toHaveLength(1)

    desktopA.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Mirrored',
      body: 'Agent finished',
      worktreeId: 'wt-cooldown',
      executionHost: 'runtime:host',
      emittedAt: NOW + 100,
      desktopAway: true,
      notificationSeq: 4,
      notificationEpoch: 'epoch'
    })
    desktopB.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Mirrored',
      body: 'Agent finished',
      worktreeId: 'wt-cooldown',
      executionHost: 'runtime:host',
      emittedAt: NOW + 100,
      desktopAway: true,
      notificationSeq: 4,
      notificationEpoch: 'epoch'
    })

    await Promise.all(pendingB)
    await vi.waitFor(() => expect(sentB).toHaveLength(2))
    expect(askA).not.toHaveBeenCalled()
    expect(sentA).toHaveLength(1)
  })
})
