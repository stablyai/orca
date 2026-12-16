import '../../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { WebSocketServer, type WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { E2EEChannel } from './e2ee-channel'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { configureRemoteRuntimeE2EEV2HostLatch } from '../../../../../shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch'
import {
  hostKeyMismatchError,
  invalidRemoteRuntimeResponseError
} from '../../../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import {
  runtimeHostStatusBlockedReason,
  runtimeHostStatusError
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { RuntimeHostStatusOwner } from '../../../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import {
  clearRuntimeEnvironmentContactLoss,
  isRuntimeEnvironmentContactLost,
  noteRuntimeEnvironmentStatusContact,
  RUNTIME_CONTACT_LOST_AFTER_MS
} from '../../../../ipc/runtime-environments/status/runtime-environment-contact-loss'
import {
  ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY,
  ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { addEnvironmentFromPairingCode } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store-operations'
import { encodePairingOffer } from '../../../../../shared/remote-runtime/pairing/pairing'
import { callRuntimeEnvironment } from '../../../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import {
  getRuntimeEnvironmentStatusSnapshot,
  resetRuntimeEnvironmentStatusOwners
} from '../../../../ipc/runtime-environments/connections/runtime-environment-request-connections'
import { resetRuntimeEnvironmentCapabilityEvidence } from '../../../../ipc/runtime-environments/connections/runtime-environment-capability-evidence'
import type { PairedRuntimeConnection } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

type RunningServer = {
  port: number
  close: () => Promise<void>
}

const WIN_TOKEN = 'secret-win-token'
const UBUNTU_TOKEN = 'secret-ubuntu-token'
const openServers: RunningServer[] = []
let userDataPath = ''

async function startDualBootServer(args: {
  port: number
  keyPair: nacl.BoxKeyPair
  token: string
  runtimeId: string
}): Promise<RunningServer> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: args.port })
  server.on('connection', (ws: WebSocket) => {
    const channel = new E2EEChannel(ws, {
      serverSecretKey: args.keyPair.secretKey,
      resolveAuthenticatedDevice: (candidate) =>
        candidate === args.token
          ? {
              deviceId: `device-${args.runtimeId}`,
              scope: 'runtime',
              clientId: candidate,
              callerFingerprint: `fp-${args.runtimeId}`,
              credentialRevision: 0,
              deviceToken: candidate
            }
          : null,
      onReady: () => {},
      onError: (code, reason) => ws.close(code, reason)
    })
    channel.onMessage((plaintext, reply) => {
      const parsed: unknown = JSON.parse(plaintext)
      if (typeof parsed !== 'object' || parsed === null) {
        return
      }
      const id = 'id' in parsed ? parsed.id : undefined
      const method = 'method' in parsed ? parsed.method : undefined
      const result: RuntimeStatus = {
        runtimeId: args.runtimeId,
        rendererGraphEpoch: 1,
        graphStatus: 'ready',
        authoritativeWindowId: 1,
        liveTabCount: 0,
        liveLeafCount: 0,
        hostPlatform: 'win32',
        capabilities: [
          ORCHESTRATION_PEER_MAIL_RUNTIME_CAPABILITY,
          ORCHESTRATION_PEER_BOT_MAIL_RUNTIME_CAPABILITY
        ]
      }
      reply(
        JSON.stringify({
          id,
          ok: true,
          result: method === 'status.get' ? result : { ok: true },
          _meta: { runtimeId: args.runtimeId }
        })
      )
    })
    ws.on('message', (data: Buffer) => {
      channel.handleRawMessage(data.toString())
    })
  })
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address()
  const boundPort = typeof address === 'object' && address ? address.port : args.port
  const running: RunningServer = {
    port: boundPort,
    close: () =>
      new Promise((resolve) => {
        for (const client of server.clients) {
          client.terminate()
        }
        server.close(() => resolve())
      })
  }
  openServers.push(running)
  return running
}

function connectionFor(
  port: number,
  keyPair: nacl.BoxKeyPair,
  token: string
): PairedRuntimeConnection {
  return {
    endpoint: `ws://127.0.0.1:${port}`,
    hostPublicKeyB64: Buffer.from(keyPair.publicKey).toString('base64'),
    credential: { kind: 'token', deviceToken: token }
  }
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-dual-boot-e2ee-'))
  configureRemoteRuntimeE2EEV2HostLatch(userDataPath)
})

afterEach(async () => {
  resetRuntimeEnvironmentStatusOwners()
  resetRuntimeEnvironmentCapabilityEvidence()
  await Promise.all(openServers.splice(0).map((server) => server.close()))
  configureRemoteRuntimeE2EEV2HostLatch(null)
  clearRuntimeEnvironmentContactLoss('env-win11')
  rmSync(userDataPath, { recursive: true, force: true })
})

describe('dual-boot paired servers sharing one address (host key mismatch)', () => {
  it('treats a foreign host key as unreached rather than incompatible', () => {
    const mismatch = runtimeHostStatusError(hostKeyMismatchError())
    if (mismatch.ok) {
      throw new Error('expected host key mismatch failure')
    }
    expect(mismatch.error.code).toBe('invalid_runtime_response')
    expect(runtimeHostStatusBlockedReason(mismatch)).toBeNull()
    expect(
      runtimeHostStatusBlockedReason(
        runtimeHostStatusError(invalidRemoteRuntimeResponseError('bad frame'))
      )
    ).toBe('incompatible')

    const base = 1_700_000_000_000
    clearRuntimeEnvironmentContactLoss('env-win11')
    noteRuntimeEnvironmentStatusContact('env-win11', mismatch, base)
    noteRuntimeEnvironmentStatusContact('env-win11', mismatch, base + 60_000)
    expect(isRuntimeEnvironmentContactLost('env-win11', base + RUNTIME_CONTACT_LOST_AFTER_MS)).toBe(
      false
    )
    noteRuntimeEnvironmentStatusContact('env-win11', mismatch, base + RUNTIME_CONTACT_LOST_AFTER_MS)
    expect(isRuntimeEnvironmentContactLost('env-win11', base + RUNTIME_CONTACT_LOST_AFTER_MS)).toBe(
      true
    )
  })

  it('keeps the non-running OS unavailable while another host key answers and probes immediately when forced', async () => {
    const winKey = nacl.box.keyPair()
    const ubuntuKey = nacl.box.keyPair()
    const winServer = await startDualBootServer({
      port: 0,
      keyPair: winKey,
      token: WIN_TOKEN,
      runtimeId: 'win-runtime-initial'
    })
    const sharedPort = winServer.port
    const winConnection = connectionFor(sharedPort, winKey, WIN_TOKEN)
    const initial = await sendRemoteRuntimeRequestOnSocket<RuntimeStatus>(
      winConnection,
      'status.get',
      undefined,
      5_000
    )
    expect(initial.ok).toBe(true)
    await winServer.close()

    const ubuntuServer = await startDualBootServer({
      port: sharedPort,
      keyPair: ubuntuKey,
      token: UBUNTU_TOKEN,
      runtimeId: 'ubuntu-runtime'
    })
    const owner = new RuntimeHostStatusOwner({
      environmentId: 'env-win11',
      pairingRevision: 1,
      request: (signal) =>
        sendRemoteRuntimeRequestOnSocket<RuntimeStatus>(
          winConnection,
          'status.get',
          undefined,
          5_000,
          undefined,
          undefined,
          signal
        ),
      verified: () => true,
      publish: () => {}
    })

    const whileUbuntuRuns = await owner.refresh({ timeoutMs: 5_000 })
    expect(whileUbuntuRuns.ok).toBe(false)
    if (!whileUbuntuRuns.ok) {
      expect(whileUbuntuRuns.error.code).toBe('invalid_runtime_response')
      expect(runtimeHostStatusBlockedReason(whileUbuntuRuns)).toBeNull()
    }
    expect(owner.read().verification).toBe('unavailable')
    expect(owner.read().blockedReason).toBeUndefined()

    await ubuntuServer.close()
    await startDualBootServer({
      port: sharedPort,
      keyPair: winKey,
      token: WIN_TOKEN,
      runtimeId: 'win-runtime'
    })

    const cached = await owner.refresh({ timeoutMs: 5_000 })
    expect(cached.ok).toBe(false)
    const forced = await owner.refresh({ timeoutMs: 5_000, force: true })
    expect(forced.ok).toBe(true)
    expect(owner.read().verification).toBe('verified')
    expect(owner.read().status?.runtimeId).toBe('win-runtime')

    owner.dispose()
  })

  it('probes immediately with force through callRuntimeEnvironment after the OS reboots', async () => {
    const winKey = nacl.box.keyPair()
    const ubuntuKey = nacl.box.keyPair()
    const ubuntuServer = await startDualBootServer({
      port: 0,
      keyPair: ubuntuKey,
      token: UBUNTU_TOKEN,
      runtimeId: 'ubuntu-runtime'
    })
    const winEnv = addEnvironmentFromPairingCode(userDataPath, {
      name: 't14s (Win11)',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: `ws://127.0.0.1:${ubuntuServer.port}`,
        publicKeyB64: Buffer.from(winKey.publicKey).toString('base64'),
        deviceToken: WIN_TOKEN
      })
    })

    const duringUbuntu = await callRuntimeEnvironment(
      userDataPath,
      winEnv.id,
      'status.get',
      undefined,
      5_000,
      winEnv.pairingRevision
    )
    expect(duringUbuntu.ok).toBe(false)
    if (!duringUbuntu.ok) {
      expect(duringUbuntu.error.code).toBe('invalid_runtime_response')
    }
    expect(getRuntimeEnvironmentStatusSnapshot(winEnv.id)?.verification).toBe('unavailable')

    await ubuntuServer.close()
    await startDualBootServer({
      port: ubuntuServer.port,
      keyPair: winKey,
      token: WIN_TOKEN,
      runtimeId: 'win-runtime-real-route'
    })

    const cached = await callRuntimeEnvironment(
      userDataPath,
      winEnv.id,
      'status.get',
      undefined,
      5_000,
      winEnv.pairingRevision
    )
    expect(cached.ok).toBe(false)

    const forced = await callRuntimeEnvironment(
      userDataPath,
      winEnv.id,
      'status.get',
      undefined,
      5_000,
      winEnv.pairingRevision,
      undefined,
      { force: true }
    )
    expect(forced.ok).toBe(true)
    expect(getRuntimeEnvironmentStatusSnapshot(winEnv.id)?.verification).toBe('verified')
    expect(getRuntimeEnvironmentStatusSnapshot(winEnv.id)?.status?.runtimeId).toBe(
      'win-runtime-real-route'
    )
  })
})
