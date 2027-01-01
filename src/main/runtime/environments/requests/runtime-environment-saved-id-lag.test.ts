// A paired host restarts with a new runtime id while the saved "last used" id cannot be written.
import '#shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  addEnvironmentFromPairingCode,
  markEnvironmentUsed,
  resolveEnvironment
} from '#shared/remote-runtime/host-store/runtime-environment-store'
import { OrcaRuntimeService } from '../../orca-runtime'
import { defineMethod } from '../../rpc/core'
import { STATUS_METHODS } from '../../rpc/methods/host-management/status'
import { OrcaRuntimeRpcServer } from '../../rpc/server/runtime-rpc'
import { closeRemoteRuntimeRequestConnection } from '../connections/runtime-environment-request-connections'
import { callRuntimeEnvironment } from './runtime-environment-transport-routing'

vi.mock('#shared/remote-runtime/host-store/runtime-environment-usage-record', () => ({
  recordRuntimeEnvironmentUsage: () => {}
}))

const UPLOAD = 'agentSessionAttachment.uploadStart'
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function startHost(userDataPath: string, wsPort: number) {
  const runtime = new OrcaRuntimeService()
  const received: string[] = []
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort,
    methods: [
      ...STATUS_METHODS,
      defineMethod({
        name: UPLOAD,
        permission: 'workspace',
        share: 'not-shared',
        callers: { phone: 'refused', teammate: 'refused' },
        params: null,
        handler: () => {
          received.push(UPLOAD)
          return { started: true }
        }
      })
    ]
  })
  await server.start()
  cleanups.push(() => server.stop().catch(() => {}))
  return { server, received, runtimeId: runtime.parts.host.getRuntimeId() }
}

it('sends a pinned upload to the verified host when its saved id lags, and to no other host', async () => {
  const hostData = mkdtempSync(join(tmpdir(), 'orca-saved-id-host-'))
  const clientData = mkdtempSync(join(tmpdir(), 'orca-saved-id-client-'))
  cleanups.push(() => {
    rmSync(hostData, { recursive: true, force: true })
    rmSync(clientData, { recursive: true, force: true })
  })
  const host = await startHost(hostData, 0)
  const offer = host.server.createPairingOffer({
    address: '127.0.0.1',
    scope: 'runtime',
    name: 'Desk'
  })
  if (!offer.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  const { id } = await addEnvironmentFromPairingCode(clientData, {
    name: 'Bot PC',
    pairingCode: offer.pairingUrl
  })
  cleanups.push(() => closeRemoteRuntimeRequestConnection(id))
  await markEnvironmentUsed(clientData, id, { runtimeId: 'before-restart' })
  const saved = await resolveEnvironment(clientData, id)
  const pairing = saved.pairingRevision ?? saved.createdAt
  const upload = (runtimeId: string, pairingRevision = pairing) =>
    callRuntimeEnvironment(clientData, id, UPLOAD, undefined, 5_000, pairingRevision, undefined, {
      expectedEnvironmentRuntimeId: runtimeId
    })
  const refused = { ok: false, error: { code: 'runtime_environment_changed' } }

  expect((await callRuntimeEnvironment(clientData, id, 'status.get', undefined)).ok).toBe(true)
  await expect(upload(host.runtimeId)).resolves.toMatchObject({ result: { started: true } })

  await expect(
    callRuntimeEnvironment(clientData, id, 'terminal.send', undefined, 5_000, pairing, undefined, {
      expectedEnvironmentRuntimeId: host.runtimeId
    })
  ).resolves.toMatchObject(refused)
  await expect(upload('another-runtime')).resolves.toMatchObject(refused)
  await expect(upload(host.runtimeId, pairing + 1)).resolves.toMatchObject(refused)
  expect(host.received).toHaveLength(1)

  await host.server.stop()
  const replacement = await startHost(hostData, Number(new URL(saved.endpoints[0].endpoint).port))
  await expect(upload(host.runtimeId)).resolves.toMatchObject(refused)
  expect(replacement.received).toHaveLength(0)
})
