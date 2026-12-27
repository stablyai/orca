import '../rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { removeTreeSync } from '../../../shared/file-write/windows-transient-lock-removal'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { OrcaRuntimeService } from '../orca-runtime'
import { defineMethod } from '../rpc/core'
import { STATUS_METHODS } from '../rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../rpc/methods/pairing/pairing'
import { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { connectPhone, pair, TARGET } from './mobile-desktop-relay-phone.test-fixture'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

it('never delivers a verified peer’s session-open request to its replacement', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'orca-peer-binding-'))
  cleanups.push(() => removeTreeSync(userData))
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  async function startServer(name: string) {
    const runtime = new OrcaRuntimeService()
    const server = new OrcaRuntimeRpcServer({
      runtime,
      userDataPath: mkdtempSync(join(userData, name)),
      methods: [
        ...STATUS_METHODS,
        ...PAIRING_METHODS,
        defineMethod({
          name: 'session.tabs.activate',
          permission: 'workspace',
          share: 'not-shared',
          callers: { phone: 'refused', teammate: 'refused' },
          params: z.object({ worktreeId: z.string(), tabId: z.string() }),
          handler: () => ({ location: { kind: 'chat', sessionId: 'seed-chat' } })
        })
      ],
      enableWebSocket: true,
      wsPort: 0
    })
    const frames: { method: string; expectedPeerFingerprint?: unknown }[] = []
    const dispatch = server['parts'].webSocketRequests.handle.bind(
      server['parts'].webSocketRequests
    )
    server['parts'].webSocketRequests.handle = (...args) => {
      frames.push(
        z
          .object({ method: z.string(), expectedPeerFingerprint: z.unknown().optional() })
          .parse(JSON.parse(args[0]))
      )
      return dispatch(...args)
    }
    runtime.setAgentSenderPeerKey(() => server.getE2EEPublicKey())
    await server.start()
    cleanups.push(() => server.stop())
    return { server, frames }
  }
  const original = await startServer('original')
  const replacement = await startServer('replacement')
  const desktop = await startServer('desktop')
  let pairing = pair(original.server, 'runtime', 'Desktop')
  const retirements = new Set<(environmentId: string) => void>()
  const hosts: MobileDesktopRelayHosts = {
    list: () => ({
      environments: [],
      statusByEnvironmentId: new Map(),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    resolve: async (environmentId) => ({ environmentId, fence: pairing.endpoint, pairing }),
    call: (_host, method, params) =>
      sendRemoteRuntimeRequestOnOwnSocket(
        pairedRuntimeConnectionFromOffer(pairing),
        method,
        params,
        5_000
      ),
    hostsBrowserPage: () => false,
    onEnvironmentRetired: (listener) => {
      retirements.add(listener)
      return () => {
        retirements.delete(listener)
      }
    },
    onStatusChanged: () => () => {},
    watchChanges: () => ({ close: () => {}, current: () => true })
  }
  desktop.server.setMobileDesktopRelayHosts(hosts)
  const phone = await connectPhone(desktop.server, 'Seed phone', cleanups)
  phone.send('verify-original', 'status.get', {})
  const status = z.object({ result: z.object({ peerFingerprint: z.string() }) })
  const peer = status.parse(await phone.next('verify-original')).result.peerFingerprint

  pairing = pair(replacement.server, 'runtime', 'Desktop')
  expect(pairing.publicKeyB64).not.toBe(original.server.getE2EEPublicKey())
  for (const retire of retirements) {
    retire('env-1')
  }
  phone.send(
    'stale',
    'session.tabs.activate',
    { worktreeId: 'folder:/seed', tabId: 'seed-tab' },
    TARGET,
    undefined,
    undefined,
    { expectedPeerFingerprint: peer }
  )
  expect(await phone.next('stale')).toMatchObject({
    ok: false,
    error: { code: 'runtime_source_mismatch' }
  })
  expect(replacement.frames.filter((frame) => frame.method === 'session.tabs.activate')).toEqual([])

  phone.send('old-status', 'status.get', {}, TARGET, undefined, undefined, {
    expectedPeerFingerprint: peer
  })
  expect(await phone.next('old-status')).toMatchObject({
    ok: false,
    error: { code: 'runtime_source_mismatch' }
  })

  phone.send('verify-replacement', 'status.get', {})
  const nextPeer = status.parse(await phone.next('verify-replacement')).result.peerFingerprint
  expect(nextPeer).not.toBe(peer)
  phone.send(
    'current',
    'session.tabs.activate',
    { worktreeId: 'folder:/seed', tabId: 'seed-tab' },
    TARGET,
    undefined,
    undefined,
    { expectedPeerFingerprint: nextPeer }
  )
  expect(await phone.next('current')).toMatchObject({
    ok: true,
    result: { location: { sessionId: 'seed-chat' } }
  })
  expect(replacement.frames.filter((frame) => frame.method === 'session.tabs.activate')).toEqual([
    { method: 'session.tabs.activate' }
  ])
})
