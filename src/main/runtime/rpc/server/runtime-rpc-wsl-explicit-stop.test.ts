import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeRequestConnection } from '../../../../shared/remote-runtime/requests/remote-runtime-request-connection'
import { ORCAD_SETTLE_WSL_CHATS_METHOD } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-wsl-explicit-stop'
import { ORCAD_TERMINAL_CENSUS_METHOD } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { ORCAD_DECLARE_CLIENT_METHOD } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-peer-desktops-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { PAIRING_METHODS } from '../methods/pairing/pairing'
import { ORCAD_TERMINAL_CENSUS_METHODS } from '../methods/orcad/orcad-terminal-census'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

it('limits chat settlement to the exact last paired desktop and cancels its fence when a peer joins', async () => {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-rpc-wsl-stop-'))
  const runtime = new OrcaRuntimeService()
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...PAIRING_METHODS, ...ORCAD_TERMINAL_CENSUS_METHODS]
  })
  const clients: RemoteRuntimeRequestConnection[] = []
  const connect = (name: string, scope: 'runtime' | 'mobile') => {
    const offer = server.createPairingOffer({ address: '127.0.0.1', scope, name })
    const parsed = offer.available ? parsePairingCode(offer.pairingUrl) : null
    if (!parsed) {
      throw new Error('Pairing unavailable')
    }
    const client = new RemoteRuntimeRequestConnection(pairedRuntimeConnectionFromOffer(parsed))
    clients.push(client)
    return client
  }
  try {
    await server.start()
    const desktop = connect('First desktop', 'runtime')
    const phone = connect('Phone', 'mobile')
    const identity = { runtimeId: runtime.getRuntimeId(), clientInstanceId: 'first-desktop' }
    expect(await desktop.request(ORCAD_SETTLE_WSL_CHATS_METHOD, identity, 5_000)).toMatchObject({
      ok: false
    })
    expect(await phone.request(ORCAD_SETTLE_WSL_CHATS_METHOD, identity, 5_000)).toMatchObject({
      ok: false,
      error: { code: 'forbidden' }
    })
    expect(await desktop.request(ORCAD_DECLARE_CLIENT_METHOD, identity, 5_000)).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    expect(
      await desktop.request(
        ORCAD_DECLARE_CLIENT_METHOD,
        { clientInstanceId: identity.clientInstanceId },
        5_000
      )
    ).toMatchObject({ ok: true })
    expect(
      await desktop.request(ORCAD_SETTLE_WSL_CHATS_METHOD, { ...identity, runtimeId: 'old' }, 5_000)
    ).toMatchObject({ ok: false })
    expect(await desktop.request(ORCAD_SETTLE_WSL_CHATS_METHOD, identity, 5_000)).toMatchObject({
      ok: true,
      result: { peers: [], leftover: 0 }
    })

    const fence = {
      activatedAt: 0,
      admissionFenceId: randomUUID(),
      closeAdmissionForMs: 60_000,
      wslExplicitStop: identity
    }
    const count = await desktop.request<{ admissionClosedUntil: number }>(
      ORCAD_TERMINAL_CENSUS_METHOD,
      fence,
      5_000
    )
    if (!count.ok) {
      throw new Error(count.error.message)
    }
    const deadline = count.result.admissionClosedUntil
    expect(runtime.terminalUpdateAdmission.ownsFence(fence.admissionFenceId, deadline)).toBe(true)
    const peer = connect('Second desktop', 'runtime')
    expect(
      await peer.request(ORCAD_DECLARE_CLIENT_METHOD, { clientInstanceId: 'second-desktop' }, 5_000)
    ).toMatchObject({ ok: true })
    expect(runtime.terminalUpdateAdmission.ownsFence(fence.admissionFenceId, deadline)).toBe(false)
    expect(await desktop.request(ORCAD_SETTLE_WSL_CHATS_METHOD, identity, 5_000)).toMatchObject({
      ok: true,
      result: { peers: [{ name: 'Second desktop' }], leftover: null }
    })
    expect(
      await desktop.request(
        ORCAD_TERMINAL_CENSUS_METHOD,
        { ...fence, closeAdmissionForMs: 0 },
        5_000
      )
    ).toMatchObject({ ok: true, result: { admissionClosedUntil: 0 } })
    expect(runtime.terminalUpdateAdmission.isClosed()).toBe(false)
  } finally {
    for (const client of clients) {
      client.close()
    }
    await server.stop()
    await removeTempDirs([userDataPath])
  }
})
