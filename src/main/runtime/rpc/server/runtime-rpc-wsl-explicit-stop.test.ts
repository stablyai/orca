import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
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
import { AgentSessionAcquisitionRootExitObservedError } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createRestTestRig,
  foundRestTestChat
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { WslProviderCloseProofs } from '../../../provider-process/wsl-provider-close-proof'
import { providerCloseWorkloadScope } from '../../../provider-process/provider-workload-exit'

const scope = vi.hoisted((): { proofs: WslProviderCloseProofs | null } => ({ proofs: null }))
vi.mock(import('../../../provider-process/wsl-provider-close-proof'), async (original) => ({
  ...(await original()),
  wslProviderCloseProofs: async () => scope.proofs
}))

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

it('reports unproven direct work across ordinary, managed and explicit stop census', async () => {
  const rig = await createRestTestRig()
  const path = join(rig.root, 'provider-close')
  let distro = '4429f5cd-7db1-4534-8c4b-aa2d23e1c511:10'
  const createProofs = () => new WslProviderCloseProofs(path, () => distro)
  const ownerProofs = createProofs()
  scope.proofs = ownerProofs
  setStructuredAgentSessionHost(rig.host)
  let affirm = false
  rig.adapter.closeSession.mockImplementation(async () => {
    providerCloseWorkloadScope.getStore()?.(() => affirm)
    throw new AgentSessionAcquisitionRootExitObservedError(new Error('writer stopped'))
  })
  const runtime = new OrcaRuntimeService()
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath: rig.root,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...PAIRING_METHODS, ...ORCAD_TERMINAL_CENSUS_METHODS]
  })
  let desktop: RemoteRuntimeRequestConnection | undefined
  try {
    await foundRestTestChat(rig)
    await server.start()
    const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'QA' })
    const paired = offer.available && parsePairingCode(offer.pairingUrl)
    if (!paired) {
      throw new Error('Pairing unavailable')
    }
    desktop = new RemoteRuntimeRequestConnection(pairedRuntimeConnectionFromOffer(paired))
    const client = desktop
    const clientInstanceId = 'wsl-stop-desktop'
    const identity = { runtimeId: runtime.getRuntimeId(), clientInstanceId }
    expect(
      await client.request(ORCAD_DECLARE_CLIENT_METHOD, { clientInstanceId }, 5_000)
    ).toMatchObject({ ok: true })
    expect(await client.request(ORCAD_SETTLE_WSL_CHATS_METHOD, identity, 5_000)).toMatchObject({
      ok: true,
      result: { leftover: null }
    })
    expect(rig.host.chatSessionCount()).toBe(0)

    const ordinary = () => client.request(ORCAD_TERMINAL_CENSUS_METHOD, { activatedAt: 0 }, 5_000)
    expect(await ordinary()).toMatchObject({ ok: true, result: { chatSessions: null } })
    setStructuredAgentSessionHost(null)
    const expectReplacementPending = async () => {
      scope.proofs = createProofs()
      expect(await ordinary()).toMatchObject({ ok: true, result: { chatSessions: null } })
      for (const wslExplicitStop of [undefined, identity]) {
        const fence = { activatedAt: 0, admissionFenceId: randomUUID(), wslExplicitStop }
        expect(
          await client.request(
            ORCAD_TERMINAL_CENSUS_METHOD,
            { ...fence, closeAdmissionForMs: 60_000 },
            5_000
          )
        ).toMatchObject({ ok: true, result: { chatSessions: null } })
        await client.request(
          ORCAD_TERMINAL_CENSUS_METHOD,
          { ...fence, closeAdmissionForMs: 0 },
          5_000
        )
      }
    }
    await expectReplacementPending()
    const [receipt] = await readdir(path)
    await rename(join(path, receipt), join(rig.root, 'lost-receipt'))
    await expectReplacementPending()
    await rename(path, join(rig.root, 'swapped-receipts'))
    await mkdir(path, { mode: 0o700 })
    await expectReplacementPending()
    scope.proofs = ownerProofs
    affirm = true
    expect(await ordinary()).toMatchObject({ ok: true, result: { chatSessions: 0 } })

    await ownerProofs.begin(
      {
        sessionId: 'prior-named-chat',
        generation: 'prior-acquisition',
        fence: 1,
        runtimeId: 'prior-runtime',
        owner: { hostId: 'local', pid: 101, processStartTimeMs: 42, spawnToken: 'prior-lease' }
      },
      () => true
    )
    scope.proofs = createProofs()
    expect(await ordinary()).toMatchObject({ ok: true, result: { chatSessions: null } })
    distro = '4429f5cd-7db1-4534-8c4b-aa2d23e1c511:20'
    expect(await ordinary()).toMatchObject({ ok: true, result: { chatSessions: 0 } })
  } finally {
    desktop?.close()
    await server.stop()
    scope.proofs = null
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})
