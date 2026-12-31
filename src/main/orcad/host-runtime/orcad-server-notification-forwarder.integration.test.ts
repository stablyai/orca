import '../../runtime/rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { createServer, type IncomingMessage } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment
} from '#shared/remote-runtime/host-store/runtime-environment-store'
import { getEnvironmentStorePath } from '#shared/remote-runtime/host-store/runtime-environment-store-records'
import { isPlainRecord } from '#shared/validation/plain-record'
import { resetSharedControlSupport } from '../../runtime/environments/connections/runtime-environment-shared-control-support'
import { reconnectRemoteRuntimeSharedControlConnection } from '../../runtime/environments/connections/runtime-environment-request-connections'
import { deriveRelayHostId } from '../../runtime/mobile-cloud-relay/director/relay-http-client'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { DesktopPushService } from '../../runtime/push/desktop-push-service'
import { PushGatewayClient } from '../../runtime/push/push-gateway-client'
import { buildPushChallengeFixture } from '../../runtime/push/push-host-challenge-fixtures'
import { eraseRpcMethods, isStreamingMethod } from '../../runtime/rpc/core'
import { STATUS_METHODS } from '../../runtime/rpc/methods/host-management/status'
import { NOTIFICATION_METHODS } from '../../runtime/rpc/methods/notifications/notifications'
import { PAIRING_METHODS } from '../../runtime/rpc/methods/pairing/pairing'
import type { E2EEKeypair } from '../../runtime/rpc/server/pairing/e2ee-keypair'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { OrcadServerNotificationForwarder } from './orcad-server-notification-forwarder'

type SentPush = {
  registrationIds: string[]
  notification: Record<string, unknown>
}

function currentWallClockMs(): number {
  // ast-grep-ignore: test-no-wall-clock -- E2EE push challenges and reconnect catch-up windows run against real wall time in this loopback integration test.
  return Date.now()
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
}

async function startFakePushGateway(
  hostKeypair: E2EEKeypair,
  cleanups: (() => Promise<void> | void)[]
): Promise<{ origin: string; sent: SentPush[] }> {
  const sent: SentPush[] = []
  const hostFingerprint = deriveRelayHostId(hostKeypair.publicKey)
  let registrationSeq = 0
  let origin = ''
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', origin)
    const sendJson = (status: number, payload: unknown): void => {
      const text = JSON.stringify(payload)
      res.writeHead(status, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(text),
        connection: 'close'
      })
      res.end(text)
    }
    if (req.method === 'POST' && url.pathname === '/v1/host/challenge') {
      await readJsonBody(req)
      const fixture = buildPushChallengeFixture({
        hostKeypair,
        gatewayOrigin: origin,
        hostFingerprint,
        issuedAt: currentWallClockMs()
      })
      sendJson(200, fixture.challenge)
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/host/session') {
      await readJsonBody(req)
      sendJson(200, {
        sessionToken: 'fake-session-token',
        expiresAt: currentWallClockMs() + 300_000,
        hostFingerprint
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/devices') {
      await readJsonBody(req)
      sendJson(200, { registrationId: `reg-${++registrationSeq}` })
      return
    }
    if (req.method === 'DELETE' && url.pathname.startsWith('/v1/devices/')) {
      res.writeHead(204, { connection: 'close' })
      res.end()
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/send') {
      const body = await readJsonBody(req)
      if (
        !isPlainRecord(body) ||
        !Array.isArray(body.registrationIds) ||
        !isPlainRecord(body.notification)
      ) {
        res.writeHead(400, { connection: 'close' })
        res.end()
        return
      }
      const registrationIds = body.registrationIds.filter(
        (entry): entry is string => typeof entry === 'string'
      )
      sent.push({ registrationIds, notification: body.notification })
      sendJson(200, {
        results: registrationIds.map((registrationId) => ({
          registrationId,
          status: 'queued'
        }))
      })
      return
    }
    res.writeHead(404, { connection: 'close' })
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Fake push gateway did not bind to an IP port')
  }
  origin = `http://127.0.0.1:${address.port}`
  cleanups.push(
    () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      )
  )
  return { origin, sent }
}

describe('OrcadServerNotificationForwarder (hub + spoke E2EE)', () => {
  const cleanups: (() => Promise<void> | void)[] = []

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
    resetSharedControlSupport()
  })

  async function startHeadlessHost(
    root: string,
    name: string,
    options?: { userDataPath?: string; wsPort?: number; includeNotifications?: boolean }
  ) {
    const userDataPath = options?.userDataPath ?? mkdtempSync(join(root, `${name}-`))
    const runtime = new OrcaRuntimeService()
    let activeNotificationStreams = 0
    let completedMissedReads = 0
    const notificationMethods =
      options?.includeNotifications === false
        ? []
        : eraseRpcMethods(NOTIFICATION_METHODS).map((method) => {
            if (method.name === 'notifications.subscribe' && isStreamingMethod(method)) {
              return {
                ...method,
                handler: async (
                  params: unknown,
                  context: Parameters<typeof method.handler>[1],
                  emit: Parameters<typeof method.handler>[2]
                ) => {
                  activeNotificationStreams += 1
                  try {
                    await method.handler(params, context, emit)
                  } finally {
                    activeNotificationStreams -= 1
                  }
                }
              }
            }
            if (method.name === 'notifications.getMissedSince' && !isStreamingMethod(method)) {
              return {
                ...method,
                handler: async (params: unknown, context: Parameters<typeof method.handler>[1]) => {
                  const result = await method.handler(params, context)
                  completedMissedReads += 1
                  return result
                }
              }
            }
            return method
          })
    const server = new OrcaRuntimeRpcServer({
      runtime,
      userDataPath,
      methods: [...STATUS_METHODS, ...PAIRING_METHODS, ...notificationMethods],
      enableWebSocket: true,
      wsPort: options?.wsPort ?? 0,
      preferPinnedWsPort: options?.wsPort !== undefined,
      requirePinnedWsPort: options?.wsPort !== undefined
    })
    await server.start()
    cleanups.push(async () => {
      await runtime.parts.events.mobileNotifications.closeDismissals()
      await server.stop()
    })
    return {
      runtime,
      server,
      userDataPath,
      getActiveNotificationStreams: () => activeNotificationStreams,
      getCompletedMissedReads: () => completedMissedReads
    }
  }

  // Runs two real E2EE WebSocket servers plus restart/reconnect flows over loopback.
  it('forwards originated notifications, respects desktopAway, deduplicates copies, withdraws dismissals, and follows add/remove/push lifecycle', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-orcad-notif-fwd-'))
    cleanups.push(() => removeTreeSync(root))

    const hub = await startHeadlessHost(root, 'hub')
    const spoke = await startHeadlessHost(root, 'spoke')
    setAppEnvironment({
      getPath: () => hub.userDataPath,
      getAppPath: () => hub.userDataPath,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })

    const gateway = await startFakePushGateway(hub.server.getE2EEKeypair()!, cleanups)
    const { sent } = gateway
    const gatewayClient = new PushGatewayClient({
      gatewayUrl: gateway.origin,
      keypair: hub.server.getE2EEKeypair()!,
      fetch: globalThis.fetch
    })

    const pushService = DesktopPushService.create({
      runtime: hub.runtime,
      runtimeRpc: hub.server,
      gatewayUrl: gateway.origin,
      client: gatewayClient
    })
    expect(pushService).not.toBeNull()
    pushService!.start()
    cleanups.push(() => pushService!.stop())

    const spokeOffer = spoke.server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Hub'
    })
    if (!spokeOffer.available) {
      throw new Error(`Failed to create spoke pairing offer: ${spokeOffer.reason}`)
    }
    const added = await addEnvironmentFromPairingCode(hub.userDataPath, {
      name: 'Spoke A',
      pairingCode: spokeOffer.pairingUrl
    })
    const envId = added.id
    const executionHost = `runtime:${envId}` as const

    // Pre-startup notification on spoke before hub has any push registrations.
    spoke.runtime.parts.events.mobileNotifications.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Before start',
      body: 'Should never be pushed',
      worktreeId: 'wt-old',
      agentState: 'done',
      notificationId: 'old-before-start',
      emittedAt: currentWallClockMs()
    })

    const hubRegistry = hub.server.getDeviceRegistry()!
    const forwarder = new OrcadServerNotificationForwarder({
      userDataPath: hub.userDataPath,
      mobileNotifications: hub.runtime.parts.events.mobileNotifications,
      registry: hubRegistry,
      selfPublicKeyB64: hub.server.getE2EEPublicKey()
    })
    forwarder.start()
    cleanups.push(() => forwarder.stop())

    // With no phone registered for push, hub must open zero connections to spoke.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(spoke.getActiveNotificationStreams()).toBe(0)
    expect(spoke.server.readClientActivity().openConnections).toBe(0)
    expect(sent).toEqual([])

    // Register two phones: one only-when-away, one always-notify.
    const phoneAway = hubRegistry.addDevice('Phone Away', 'mobile')
    const phoneAlways = hubRegistry.addDevice('Phone Always', 'mobile')
    const regAway = await pushService!.register({
      deviceId: phoneAway.deviceId,
      platform: 'ios',
      token: 'tok-away',
      filter: { onlyWhenDesktopAway: true }
    })
    const regAlways = await pushService!.register({
      deviceId: phoneAlways.deviceId,
      platform: 'ios',
      token: 'tok-always',
      filter: { onlyWhenDesktopAway: false }
    })
    expect(regAway.registered).toBe(true)
    expect(regAlways.registered).toBe(true)
    const regAwayId = regAway.registered ? regAway.registrationId : ''
    const regAlwaysId = regAlways.registered ? regAlways.registrationId : ''

    // Wait for hub's subscription and initial seed getMissedSince to attach to spoke.
    await vi.waitFor(
      () => {
        expect(spoke.getActiveNotificationStreams()).toBe(1)
        expect(spoke.getCompletedMissedReads()).toBeGreaterThanOrEqual(1)
      },
      { timeout: 10_000 }
    )
    expect(sent).toEqual([])

    // 1) Originated alert with desktopAway=true reaches both phones with executionHost and wrapped ID.
    spoke.runtime.parts.events.mobileNotifications.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Agent finished',
      body: 'Spoke worktree ready',
      worktreeId: 'wt-1',
      paneKey: 'tab-1:leaf-1',
      agentState: 'done',
      notificationId: 'spoke-alert-1',
      emittedAt: currentWallClockMs(),
      desktopAway: true
    })
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(1), { timeout: 10_000 })
    expect(sent[0]).toMatchObject({
      registrationIds: [regAwayId, regAlwaysId],
      notification: {
        title: 'Agent finished',
        body: 'Spoke worktree ready',
        worktreeId: 'wt-1',
        paneKey: 'tab-1:leaf-1',
        executionHost,
        notificationId: JSON.stringify([executionHost, 'spoke-alert-1'])
      }
    })
    const firstPush = sent[0]!.notification

    // 2) Originated alert with desktopAway=false reaches ONLY the always-notify phone.
    spoke.runtime.parts.events.mobileNotifications.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Desktop active alert',
      body: 'User is at keyboard',
      worktreeId: 'wt-2',
      agentState: 'done',
      notificationId: 'spoke-alert-2',
      emittedAt: currentWallClockMs(),
      desktopAway: false
    })
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(2), { timeout: 10_000 })
    expect(sent[1]).toMatchObject({
      registrationIds: [regAlwaysId],
      notification: {
        title: 'Desktop active alert',
        executionHost,
        notificationId: JSON.stringify([executionHost, 'spoke-alert-2'])
      }
    })

    // 3) Mirrored copies on spoke (executionHost or wrapped notificationId) are dropped.
    spoke.runtime.parts.events.mobileNotifications.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Mirrored copy',
      body: 'Should be dropped',
      worktreeId: 'wt-3',
      executionHost: 'runtime:another-server',
      notificationId: '["runtime:another-server","copy-1"]',
      agentState: 'done',
      emittedAt: currentWallClockMs(),
      desktopAway: true
    })

    // 4) Dismissing spoke-alert-1 on spoke sends a dismiss push matching the hub's delivery identity.
    spoke.runtime.parts.events.mobileNotifications.dismiss('spoke-alert-1')
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(3), { timeout: 10_000 })
    expect(sent[2]!.notification).toMatchObject({
      kind: 'dismiss',
      notificationId: JSON.stringify([executionHost, 'spoke-alert-1']),
      notificationEpoch: firstPush.notificationEpoch,
      notificationSeq: firstPush.notificationSeq
    })

    // 5) Removing the saved server unsubscribes immediately without restarting hub.
    await removeEnvironment(hub.userDataPath, envId)
    await vi.waitFor(() => expect(spoke.getActiveNotificationStreams()).toBe(0), {
      timeout: 10_000
    })

    // 6) Re-adding the saved server re-subscribes immediately without restarting hub.
    const missedReadsBeforeReAdd = spoke.getCompletedMissedReads()
    const secondOffer = spoke.server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Hub 2',
      rotate: true
    })
    if (!secondOffer.available) {
      throw new Error(`Failed to create second spoke pairing offer: ${secondOffer.reason}`)
    }
    const reAdded = await addEnvironmentFromPairingCode(hub.userDataPath, {
      name: 'Spoke A Again',
      pairingCode: secondOffer.pairingUrl
    })
    await vi.waitFor(
      () => {
        expect(spoke.getActiveNotificationStreams()).toBe(1)
        expect(spoke.getCompletedMissedReads()).toBeGreaterThan(missedReadsBeforeReAdd)
      },
      { timeout: 10_000 }
    )
    spoke.runtime.parts.events.mobileNotifications.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'After re-add',
      body: 'Delivered dynamically',
      worktreeId: 'wt-readd',
      agentState: 'done',
      notificationId: 'spoke-readd-1',
      emittedAt: currentWallClockMs(),
      desktopAway: true
    })
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(4), { timeout: 10_000 })
    expect(sent[3]!.notification).toMatchObject({
      title: 'After re-add',
      executionHost: `runtime:${reAdded.id}`
    })

    // 7) Spoke restart + reconnect catches up recent missed alerts while skipping stale/dismissed ones.
    const spokePort = Number(new URL(spoke.server.getWebSocketEndpoint()!).port)
    await spoke.server.stop()
    await vi.waitFor(() => expect(spoke.getActiveNotificationStreams()).toBe(0), {
      timeout: 10_000
    })
    const restartedSpoke = await startHeadlessHost(root, 'spoke-restarted', {
      userDataPath: spoke.userDataPath,
      wsPort: spokePort
    })
    const now = currentWallClockMs()
    restartedSpoke.runtime.parts.events.mobileNotifications.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Stale while offline',
      body: 'Older than catchup window',
      worktreeId: 'wt-stale',
      agentState: 'done',
      notificationId: 'spoke-offline-stale',
      emittedAt: now - 10 * 60_000,
      desktopAway: true
    })
    restartedSpoke.runtime.parts.events.mobileNotifications.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Read while offline',
      body: 'Dismissed before reconnect',
      worktreeId: 'wt-read-offline',
      agentState: 'done',
      notificationId: 'spoke-offline-read',
      emittedAt: now - 10_000,
      desktopAway: true
    })
    restartedSpoke.runtime.parts.events.mobileNotifications.dismiss('spoke-offline-read')
    restartedSpoke.runtime.parts.events.mobileNotifications.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Missed while offline',
      body: 'Recent enough to catch up',
      worktreeId: 'wt-catchup',
      agentState: 'done',
      notificationId: 'spoke-offline-recent',
      emittedAt: now - 5_000,
      desktopAway: true
    })
    reconnectRemoteRuntimeSharedControlConnection(reAdded.id)
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(5), { timeout: 10_000 })
    expect(sent.slice(4).map((entry) => entry.notification.title)).toEqual(['Missed while offline'])

    // 8) Unregistering all phones tears down all spoke subscriptions.
    await pushService!.unregister(phoneAway.deviceId)
    await pushService!.unregister(phoneAlways.deviceId)
    await vi.waitFor(() => expect(restartedSpoke.getActiveNotificationStreams()).toBe(0), {
      timeout: 10_000
    })
  }, 30_000)

  // Exercises real 2s + 4s reconnect backoff timers over loopback E2EE WebSockets.
  it('recovers after a server end frame and a transient registry read error during reconnect', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-orcad-notif-retry-'))
    cleanups.push(() => removeTreeSync(root))

    const hub = await startHeadlessHost(root, 'hub')
    const spoke = await startHeadlessHost(root, 'spoke')
    setAppEnvironment({
      getPath: () => hub.userDataPath,
      getAppPath: () => hub.userDataPath,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })

    const gateway = await startFakePushGateway(hub.server.getE2EEKeypair()!, cleanups)
    const gatewayClient = new PushGatewayClient({
      gatewayUrl: gateway.origin,
      keypair: hub.server.getE2EEKeypair()!,
      fetch: globalThis.fetch
    })
    const pushService = DesktopPushService.create({
      runtime: hub.runtime,
      runtimeRpc: hub.server,
      gatewayUrl: gateway.origin,
      client: gatewayClient
    })
    pushService!.start()
    cleanups.push(() => pushService!.stop())

    const offer = spoke.server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Hub'
    })
    if (!offer.available) {
      throw new Error(`Failed to create spoke pairing offer: ${offer.reason}`)
    }
    const added = await addEnvironmentFromPairingCode(hub.userDataPath, {
      name: 'Spoke Retry',
      pairingCode: offer.pairingUrl
    })

    const hubRegistry = hub.server.getDeviceRegistry()!
    const phone = hubRegistry.addDevice('Phone', 'mobile')
    await pushService!.register({
      deviceId: phone.deviceId,
      platform: 'ios',
      token: 'tok-retry',
      filter: { onlyWhenDesktopAway: false }
    })

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanups.push(() => warnSpy.mockRestore())

    const forwarder = new OrcadServerNotificationForwarder({
      userDataPath: hub.userDataPath,
      mobileNotifications: hub.runtime.parts.events.mobileNotifications,
      registry: hubRegistry,
      selfPublicKeyB64: hub.server.getE2EEPublicKey()
    })
    forwarder.start()
    cleanups.push(() => forwarder.stop())

    await vi.waitFor(
      () => {
        expect(spoke.getActiveNotificationStreams()).toBe(1)
        expect(spoke.getCompletedMissedReads()).toBeGreaterThanOrEqual(1)
      },
      { timeout: 10_000 }
    )

    // Corrupt the registry file transiently while the spoke ends the stream with a type='end' frame.
    const storePath = getEnvironmentStorePath(hub.userDataPath)
    const originalStore = readFileSync(storePath, 'utf8')
    writeFileSync(storePath, '{corrupt', 'utf8')
    spoke.runtime.parts.events.subscriptions.cleanupByPrefix('notifications-')
    await vi.waitFor(() => expect(spoke.getActiveNotificationStreams()).toBe(0), {
      timeout: 10_000
    })

    // Wait for connect()'s first retry to hit the corrupt registry file and back off rather than stop.
    await vi.waitFor(
      () => {
        expect(
          warnSpy.mock.calls.some(
            ([message]) =>
              message === '[notifications] Failed to read saved server registry; retrying:'
          )
        ).toBe(true)
      },
      { timeout: 10_000 }
    )
    expect(spoke.getActiveNotificationStreams()).toBe(0)

    const missedReadsBeforeRecovery = spoke.getCompletedMissedReads()
    writeFileSync(storePath, originalStore, 'utf8')
    await vi.waitFor(
      () => {
        expect(spoke.getActiveNotificationStreams()).toBe(1)
        expect(spoke.getCompletedMissedReads()).toBeGreaterThan(missedReadsBeforeRecovery)
      },
      { timeout: 10_000 }
    )
    spoke.runtime.parts.events.mobileNotifications.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Recovered after corrupt read',
      body: 'Stream resumed cleanly',
      worktreeId: 'wt-recover',
      agentState: 'done',
      notificationId: 'spoke-recovered-1',
      emittedAt: currentWallClockMs(),
      desktopAway: true
    })
    await vi.waitFor(() => expect(gateway.sent.length).toBeGreaterThanOrEqual(1), {
      timeout: 10_000
    })
    expect(gateway.sent[0]!.notification).toMatchObject({
      title: 'Recovered after corrupt read',
      executionHost: `runtime:${added.id}`
    })
  }, 30_000)

  // Waits past the real 2s base backoff window over loopback E2EE to assert retries stopped.
  it('stops retrying when a saved server returns method_not_found for notifications.subscribe', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-orcad-notif-legacy-'))
    cleanups.push(() => removeTreeSync(root))

    const hub = await startHeadlessHost(root, 'hub')
    const legacySpoke = await startHeadlessHost(root, 'legacy-spoke', {
      includeNotifications: false
    })
    setAppEnvironment({
      getPath: () => hub.userDataPath,
      getAppPath: () => hub.userDataPath,
      getVersion: () => '0.0.0-test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })

    const gateway = await startFakePushGateway(hub.server.getE2EEKeypair()!, cleanups)
    const gatewayClient = new PushGatewayClient({
      gatewayUrl: gateway.origin,
      keypair: hub.server.getE2EEKeypair()!,
      fetch: globalThis.fetch
    })
    const pushService = DesktopPushService.create({
      runtime: hub.runtime,
      runtimeRpc: hub.server,
      gatewayUrl: gateway.origin,
      client: gatewayClient
    })
    pushService!.start()
    cleanups.push(() => pushService!.stop())

    const offer = legacySpoke.server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Hub'
    })
    if (!offer.available) {
      throw new Error(`Failed to create legacy spoke pairing offer: ${offer.reason}`)
    }
    await addEnvironmentFromPairingCode(hub.userDataPath, {
      name: 'Legacy Spoke',
      pairingCode: offer.pairingUrl
    })

    const hubRegistry = hub.server.getDeviceRegistry()!
    const phone = hubRegistry.addDevice('Phone', 'mobile')
    await pushService!.register({
      deviceId: phone.deviceId,
      platform: 'ios',
      token: 'tok-legacy',
      filter: { onlyWhenDesktopAway: false }
    })

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanups.push(() => warnSpy.mockRestore())

    const forwarder = new OrcadServerNotificationForwarder({
      userDataPath: hub.userDataPath,
      mobileNotifications: hub.runtime.parts.events.mobileNotifications,
      registry: hubRegistry,
      selfPublicKeyB64: hub.server.getE2EEPublicKey()
    })
    forwarder.start()
    cleanups.push(() => forwarder.stop())

    // Wait for the initial status.get + notifications.subscribe refusal to mark the stream unsupported.
    await vi.waitFor(
      () => {
        expect(
          warnSpy.mock.calls.some(
            ([message]) =>
              message ===
              '[notifications] Saved server does not support notifications.subscribe; skipping until re-paired:'
          )
        ).toBe(true)
      },
      { timeout: 10_000 }
    )
    const settledAt = legacySpoke.server.readClientActivity().lastRequestAt
    expect(settledAt).toBeGreaterThan(0)

    // Past the 2s base backoff, no further subscribe retries should hit the legacy server.
    // ast-grep-ignore: test-no-real-time-wait -- negative assertion verifying no retry fires past the real 2s base backoff over loopback WS.
    await new Promise((resolve) => setTimeout(resolve, 2_500))
    expect(legacySpoke.server.readClientActivity().lastRequestAt).toBe(settledAt)
  }, 30_000)
})
