import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotificationPushCoverageParams } from '#shared/rpc-contract/notifications/notifications-params'
import type { MobilePushDeliveryMode } from './mobile-push-delivery-policy'
import { PushDispatcher, type PushDispatcherRegistry } from './push-dispatcher'
import type { ExecutionHostPushCoverage, MirrorCoverage } from './push-burst-slots'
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

  function start(deliveryMode: MobilePushDeliveryMode, coverage?: ExecutionHostPushCoverage) {
    const sent: PushSendNotification[] = []
    const sentTo: string[] = []
    const client: Pick<PushGatewayClient, 'send'> = {
      send: async ({ registrationIds, notification }) => {
        sent.push(notification)
        sentTo.push(...registrationIds)
        return {
          ok: true,
          results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
        }
      }
    }
    const devices: ReturnType<PushDispatcherRegistry['listDevices']>[number][] = [
      {
        deviceId: 'phone-1',
        pushRegistration: {
          registrationId: 'reg-1',
          tokenDigest: 'phone-digest',
          filter: { onlyWhenDesktopAway: false },
          expiresAt: NOW + 60_000
        }
      }
    ]
    const dispatcher = new PushDispatcher({
      client,
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      deliveryMode,
      coverage
    })
    dispatcher.start()
    return { dispatcher, sent, sentTo, devices }
  }

  it("does not tell an older mirror that another pane's push covered this question", async () => {
    const { dispatcher } = start('full')
    const question = {
      type: 'notification',
      source: 'agent-task-complete',
      agentState: 'blocked',
      worktreeId: 'repo',
      notificationEpoch: 'epoch-1',
      title: 'Needs input',
      body: 'Continue?',
      emittedAt: NOW,
      agentTurnId: 'turn'
    } as const
    const request = NotificationPushCoverageParams.parse({
      subject: 'repo',
      tokenDigests: ['phone-digest'],
      alertId: 'blocked:turn:tab:b'
    })

    dispatcher.enqueue({ ...question, paneKey: 'tab:a', notificationSeq: 1 })
    expect(await dispatcher.coveredTokenDigests(request)).toEqual({ coveredTokenDigests: [] })
    dispatcher.enqueue({ ...question, paneKey: 'tab:b', notificationSeq: 2 })
    expect(await dispatcher.coveredTokenDigests(request)).toEqual({
      coveredTokenDigests: ['phone-digest']
    })
  })

  it('does not send a dismissed mirrored alert after coverage resolves', async () => {
    let resolveCoverage: (covered: MirrorCoverage) => void = () => {}
    const pending = new Promise<MirrorCoverage>((resolve) => {
      resolveCoverage = resolve
    })
    const { dispatcher, sent } = start('full', { ask: () => pending })
    const alert = {
      type: 'notification',
      source: 'agent-task-complete',
      title: 'repo',
      body: 'done',
      worktreeId: 'repo',
      paneKey: 'pane-1',
      executionHost: 'runtime:env-1',
      notificationId: 'agent:repo:pane-1:1000',
      notificationEpoch: 'epoch-1',
      agentState: 'done',
      emittedAt: NOW,
      desktopAway: true
    } as const

    dispatcher.enqueue({ ...alert, notificationSeq: 1 })
    dispatcher.enqueue({ ...alert, notificationSeq: 3 })
    dispatcher.enqueue({
      type: 'dismiss',
      notificationId: alert.notificationId,
      notificationEpoch: 'epoch-1',
      notificationSeq: 4,
      dismissedDelivery: {
        notificationId: alert.notificationId,
        notificationEpoch: 'epoch-1',
        notificationSeq: 1
      }
    })
    resolveCoverage({ digests: new Set(), receipts: new Map() })
    await new Promise(setImmediate)

    expect(sent.map((n) => [n.kind ?? 'alert', n.notificationSeq])).toEqual([
      ['dismiss', 1],
      ['alert', 3]
    ])
  })

  it.each([
    [false, ['reg-1']],
    [true, ['reg-1', 'reg-away', 'reg-legacy-away']],
    [undefined, ['reg-1', 'reg-away', 'reg-legacy-away']]
  ])(
    'holds only away-only phones while a desktop is active on the execution host (away: %s)',
    async (desktopAway, expected) => {
      const { dispatcher, devices, sentTo } = start('full', {
        ask: async () => ({ digests: new Set(), receipts: new Map(), desktopAway })
      })
      const away = { filter: { onlyWhenDesktopAway: true }, expiresAt: NOW + 60_000 }
      devices.push(
        {
          deviceId: 'phone-2',
          pushRegistration: { ...away, registrationId: 'reg-away', tokenDigest: 'away-digest' }
        },
        {
          deviceId: 'phone-3',
          pushRegistration: { ...away, registrationId: 'reg-legacy-away' }
        }
      )

      dispatcher.enqueue({
        type: 'notification',
        source: 'agent-task-complete',
        title: 'repo',
        body: 'done',
        worktreeId: 'repo',
        paneKey: 'pane-1',
        executionHost: 'runtime:env-1',
        agentState: 'done',
        emittedAt: NOW,
        desktopAway: true,
        notificationSeq: 1,
        notificationEpoch: 'epoch-1'
      })
      await new Promise(setImmediate)

      expect(sentTo).toEqual(expected)
    }
  )

  it.each([
    ['redacted', 'agent:repo-1%3A%3A%2FUsers%2Falice%2Fsecret-repo:pane-1:1767225600000'],
    ['full', 'agent-attention:local%00%00new:retry:question:q1'],
    ['disabled', 'agent-attention:local%00%00new:retry:question:q1']
  ] as const)('redacts private payloads in %s mode', (deliveryMode, notificationId) => {
    const { dispatcher, sent } = start(deliveryMode)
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

  it('masks secrets in the text a full push sends to the gateway', () => {
    const { dispatcher, sent } = start('full')
    const token = ['ghp', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('_')
    dispatcher.enqueue({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'web / fix-login - Claude finished',
      body: `Done. .env has API_SECRET=fake-value-7f3a and ${token}, see src/config.ts on fix/login.`,
      worktreeId: 'repo-1::/Users/alice/web',
      agentState: 'done',
      emittedAt: NOW,
      notificationSeq: 1,
      notificationEpoch: 'epoch'
    })

    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      title: 'web / fix-login - Claude finished',
      body: 'Done. .env has API_SECRET=[redacted:labeled-kv] and [redacted:github-token], see src/config.ts on fix/login.',
      worktreeId: 'repo-1::/Users/alice/web'
    })
  })
})
