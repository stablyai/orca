import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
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
      readDeliveryMode: () => 'redacted'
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
      readDeliveryMode: () => 'redacted'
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

  it('resends a pending full-content retry redacted, or not at all, after the mode tightens', async () => {
    const devices = [
      {
        deviceId: 'phone',
        pushRegistration: {
          registrationId: 'reg',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const sent: PushSendNotification[] = []
    let failNext = true
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds, notification }) => {
        sent.push(notification)
        if (failNext) {
          failNext = false
          return { ok: false, reason: 'unreachable' }
        }
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    }
    let mode: 'full' | 'redacted' | 'disabled' = 'full'
    let retry: (() => void) | undefined
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      readDeliveryMode: () => mode,
      scheduleRetry: (run) => {
        retry = run
      }
    })
    dispatcher.start()
    const event = {
      type: 'notification' as const,
      source: 'agent-task-complete' as const,
      title: 'secret-repo',
      body: 'Agent finished',
      worktreeId: 'repo::/Users/alice/secret-repo',
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    }
    dispatcher.enqueue(event)
    await vi.waitFor(() => expect(retry).toBeDefined())
    mode = 'redacted'
    retry!()
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toMatchObject({ title: 'Orca' })
    expect(JSON.stringify(sent[1])).not.toContain('secret-repo')

    failNext = true
    retry = undefined
    dispatcher.enqueue({ ...event, notificationSeq: 2 })
    await vi.waitFor(() => expect(retry).toBeDefined())
    mode = 'disabled'
    retry!()
    await Promise.resolve()
    expect(sent).toHaveLength(3)
  })

  it('dismisses with the id form the alert was sent with, never a raw id while redacted', () => {
    const devices = [
      {
        deviceId: 'phone',
        pushRegistration: {
          registrationId: 'reg',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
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
    let mode: 'full' | 'redacted' = 'redacted'
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      readDeliveryMode: () => mode
    })
    dispatcher.start()
    const alert = (notificationId: string, notificationSeq: number) => ({
      type: 'notification' as const,
      source: 'agent-task-complete' as const,
      title: 'secret-repo',
      body: 'done',
      notificationId,
      desktopAway: true,
      notificationSeq,
      notificationEpoch: 'epoch'
    })
    const dismiss = (notificationId: string, notificationSeq: number) => ({
      type: 'dismiss' as const,
      notificationId,
      notificationSeq,
      notificationEpoch: 'epoch'
    })

    dispatcher.enqueue(alert('agent:/Users/alice/secret-repo:1', 1))
    mode = 'full'
    dispatcher.enqueue(dismiss('agent:/Users/alice/secret-repo:1', 2))
    expect(sent[1].notificationId).toBe(sent[0].notificationId)

    dispatcher.enqueue(alert('agent:/Users/alice/secret-repo:2', 3))
    mode = 'redacted'
    dispatcher.enqueue(dismiss('agent:/Users/alice/secret-repo:2', 4))
    expect(sent[3].notificationId).not.toContain('secret-repo')
  })

  it('replays an unchanged retry byte for byte and lets the gateway skip a send the mode no longer allows', async () => {
    const devices = [
      {
        deviceId: 'phone',
        pushRegistration: {
          registrationId: 'reg',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 600_000
        }
      }
    ]
    const sent: PushSendNotification[] = []
    let mode: 'full' | 'redacted' = 'full'
    let onAttempt: (() => void) | undefined
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds, notification, stillAllowed }) => {
        // Stands in for the client's session wait or 401 re-auth before the request leaves.
        onAttempt?.()
        if (stillAllowed && !stillAllowed()) {
          return { ok: false, reason: 'unreachable' }
        }
        sent.push(notification)
        return sent.length === 1
          ? { ok: false, reason: 'unreachable' }
          : {
              ok: true,
              results: registrationIds.map((registrationId) => ({
                registrationId,
                status: 'queued'
              }))
            }
      }
    }
    let retry: (() => void) | undefined
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      readDeliveryMode: () => mode,
      scheduleRetry: (run) => {
        retry = run
      }
    })
    dispatcher.start()
    const event = {
      type: 'notification' as const,
      source: 'agent-task-complete' as const,
      title: 'secret-repo',
      body: 'Agent finished',
      desktopAway: true,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    }
    dispatcher.enqueue(event)
    await vi.waitFor(() => expect(retry).toBeDefined())
    vi.setSystemTime(NOW + 2_000)
    retry!()
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).toEqual(sent[0])

    onAttempt = () => {
      mode = 'redacted'
    }
    dispatcher.enqueue({ ...event, notificationSeq: 2 })
    await Promise.resolve()
    expect(sent).toHaveLength(2)
  })
})
