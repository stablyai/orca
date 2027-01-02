import '#shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listEnvironments } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '#shared/remote-runtime/pairing/pairing'
import { RUNTIME_PROTOCOL_VERSION } from '#shared/remote-runtime/protocol/protocol-version'
import { PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY } from '#shared/remote-runtime/pairing/ticket-exchange-capability'
import {
  classifyPairingVerificationError,
  verifyAndAddRuntimeEnvironmentFromPairingCode
} from './runtime-environment-pairing-verification'

const socket = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('#shared/remote-runtime/requests/remote-runtime-request-socket', () => ({
  sendRemoteRuntimeRequestOnSocket: socket.send
}))

const PAIRING_CODE = encodePairingOffer({
  v: 2,
  endpoint: 'ws://192.168.1.25:41000/runtime',
  deviceToken: 'pairing-token',
  publicKeyB64: Buffer.alloc(32, 7).toString('base64'),
  scope: 'runtime'
})

const HOST_STATUS = {
  runtimeId: 'runtime-1',
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  capabilities: [PAIRING_TICKET_EXCHANGE_RUNTIME_CAPABILITY]
}

describe('pairing verification cancellation', () => {
  const dirs: string[] = []
  afterEach(() => {
    socket.send.mockReset()
    dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
  })

  it('classifies an AbortError as cancelled, not a connection failure', () => {
    const abortError = Object.assign(new Error('The operation was aborted.'), {
      name: 'AbortError'
    })
    expect(classifyPairingVerificationError(abortError, 'office:1')).toMatchObject({
      ok: false,
      kind: 'cancelled'
    })

    const controller = new AbortController()
    controller.abort()
    expect(
      classifyPairingVerificationError(new Error('socket closed'), 'office:1', controller.signal)
    ).toMatchObject({ ok: false, kind: 'cancelled' })
  })

  it('returns cancelled and persists nothing when aborted before verification starts', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-pairing-cancel-'))
    dirs.push(userDataPath)
    const controller = new AbortController()
    controller.abort()
    const stages: string[] = []
    const result = await verifyAndAddRuntimeEnvironmentFromPairingCode(
      userDataPath,
      { name: 'Office Mac', pairingCode: 'orca://pair?code=whatever', allowLoopback: true },
      { signal: controller.signal, onStage: (stage) => stages.push(stage) }
    )
    expect(result).toMatchObject({ ok: false, kind: 'cancelled' })
    expect(stages).not.toContain('saving')
    expect(await listEnvironments(userDataPath)).toEqual([])
  })

  it('still exchanges the ticket when an abort lands after the save committed', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-pairing-commit-'))
    dirs.push(userDataPath)
    const controller = new AbortController()
    const stages: string[] = []
    let exchangedToken = ''
    socket.send.mockImplementation(
      async (_connection: unknown, method: string, params: unknown) => {
        if (method === 'pairing.exchangeTicket') {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake socket receives the real exchangeTicket params, which carry deviceToken.
          exchangedToken = (params as { deviceToken: string }).deviceToken
          controller.abort()
          return { ok: true, result: {} }
        }
        if (method === 'status.get') {
          return { ok: true, result: HOST_STATUS }
        }
        throw new Error(`unexpected method ${method}`)
      }
    )
    const result = await verifyAndAddRuntimeEnvironmentFromPairingCode(
      userDataPath,
      { name: 'Office Mac', pairingCode: PAIRING_CODE },
      { signal: controller.signal, onStage: (stage) => stages.push(stage) }
    )
    expect(result.ok).toBe(true)
    expect(stages).toContain('saving')
    expect(exchangedToken).not.toBe('')
    const environments = await listEnvironments(userDataPath)
    expect(environments).toHaveLength(1)
    expect(environments[0]?.endpoints[0]?.deviceToken).toBe(exchangedToken)
  })

  it('returns cancelled and saves nothing when abort lands during verification', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-pairing-precommit-'))
    dirs.push(userDataPath)
    const controller = new AbortController()
    const stages: string[] = []
    socket.send.mockImplementation(async (_connection: unknown, method: string) => {
      if (method === 'status.get') {
        await new Promise((_resolve, reject) => {
          controller.signal.addEventListener(
            'abort',
            () =>
              reject(
                Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
              ),
            { once: true }
          )
          queueMicrotask(() => controller.abort())
        })
        return { ok: true, result: HOST_STATUS }
      }
      throw new Error(`unexpected method ${method}`)
    })
    const result = await verifyAndAddRuntimeEnvironmentFromPairingCode(
      userDataPath,
      { name: 'Office Mac', pairingCode: PAIRING_CODE },
      { signal: controller.signal, onStage: (stage) => stages.push(stage) }
    )
    expect(result).toMatchObject({ ok: false, kind: 'cancelled' })
    expect(stages).not.toContain('saving')
    expect(await listEnvironments(userDataPath)).toEqual([])
  })
})
