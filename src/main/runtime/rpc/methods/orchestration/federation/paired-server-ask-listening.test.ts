import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type * as RecipientRouting from '../messaging/recipient-routing'
import { listeningClients } from '../../../../orchestration/federation/client-asks/client-ask-listeners'
import { activePairedServerAsks } from '../../../../orchestration/federation/paired-server-asks/paired-server-asks-loop'
import { PeerMailRelay } from '../../../../orchestration/federation/peer-mail/peer-mail-relay'
import type { RpcContext } from '../../../core'
import { ORCHESTRATION_REPLY_METHOD } from '../messaging/reply-method'
import { DOCS_HOME, sessionCaller, usePairedServerRig } from './paired-server-rig.test-fixture'

vi.mock(
  '../../../../orchestration/federation/relay/federation-relay-scheduler',
  async (original) => ({
    ...(await original<object>()),
    federationRelayRetryDelayMs: () => 0
  })
)
vi.mock('../../../../hosts/platform-probe/host-descriptor', async (original) => ({
  ...(await original<object>()),
  getPublishedHostDescriptor: () => ({ installationId: 'install_a' })
}))
vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('../messaging/recipient-routing', async (importOriginal) =>
  (await import('../messaging/bot-recipient.test-fixture')).recipientRoutingMock(
    await importOriginal<typeof RecipientRouting>()
  )
)

const ClientAsks = z.object({ clientAsks: z.object({ previousPairing: z.string().optional() }) })

// When this computer listens to a paired server for its agents' asks, and when it stops.
describe('listening to a paired server for its agents asks', () => {
  const rig = usePairedServerRig()
  const { state, readyOnlyPulls, verified, ready, call, listening, allowed, ask, askerMail } = rig

  it('never listens to a server whose Orca cannot send asks', async () => {
    state.capable = false
    rig.computer.runtime.ensureOrchestrationFederationRelay()
    // Once the server's answer is read, the startup look has decided, and it started no loop.
    await vi.waitFor(async () =>
      expect(await call('pairedServerAsks.servers', {})).toMatchObject({
        servers: [{ supported: false }]
      })
    )

    expect(state.pulls).toEqual([])
    expect(activePairedServerAsks(rig.computer.runtime, 'env_s')).toBeUndefined()
  })

  it('only listens on a ready connection, stops when there is none, and starts again once verified', async () => {
    const first = Promise.withResolvers<void>()
    state.readyPullAnswered = first.resolve
    rig.computer.runtime.ensureOrchestrationFederationRelay()
    await first.promise
    const original = listeningClients(rig.server.runtime, 'install_a')
    expect(original).toHaveLength(1)
    expect(readyOnlyPulls.at(-1)).toBe(true)

    state.connected = false
    await vi.waitFor(() => expect(state.refused).toBe(1))
    // The loop ended on its first refusal: nothing retries until the server is verified again.
    await vi.waitFor(() =>
      expect(activePairedServerAsks(rig.computer.runtime, 'env_s')).toBeUndefined()
    )
    expect(state.refused).toBe(1)

    // An unreachable client leaves its old session on the server until another pull replaces it.
    const resumed = Promise.withResolvers<void>()
    state.readyPullAnswered = resumed.resolve
    state.connected = true
    for (const listener of verified) {
      listener('env_s')
    }
    await resumed.promise
    const current = listeningClients(rig.server.runtime, 'install_a')
    expect(current).toHaveLength(1)
    expect(current[0].session).not.toBe(original[0].session)
  })

  it('dials for a reply it owes even when only listening otherwise', async () => {
    await allowed()
    const sent = await ask()
    await vi.waitFor(() => expect(rig.computer.db.getUnreadMessages(DOCS_HOME)).toHaveLength(1))
    state.connected = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    await ORCHESTRATION_REPLY_METHOD.handler({ id: sent.message.id, body: 'docs/install.md' }, {
      runtime: rig.computer.runtime,
      orchestrationCaller: sessionCaller(DOCS_HOME)
    } as RpcContext)

    await vi.waitFor(() => expect(askerMail()).toEqual(['docs/install.md']))
  })

  it('listens once a server that could not be read at startup turns verified', async () => {
    state.statusFailures = 1
    rig.computer.runtime.ensureOrchestrationFederationRelay()
    await vi.waitFor(() => expect(state.statusFailures).toBe(0))
    expect(listeningClients(rig.server.runtime, 'install_a')).toEqual([])

    for (const listener of verified) {
      listener('env_s')
    }
    await vi.waitFor(() =>
      expect(listeningClients(rig.server.runtime, 'install_a')).toHaveLength(1)
    )
  })

  it('announces a re-pair on the running loop, naming the pairing it replaced', async () => {
    await listening()
    state.pairing = 'fingerprint_a2'
    await vi.waitFor(() =>
      expect(
        state.pulls.some(
          (pull) => ClientAsks.safeParse(pull).data?.clientAsks.previousPairing === 'fingerprint_a'
        )
      ).toBe(true)
    )
  })

  it('tells the server it stopped listening when its loop stops', async () => {
    await listening()

    rig.computer.runtime.stopOrchestrationFederationRelay()

    await vi.waitFor(() => expect(listeningClients(rig.server.runtime, 'install_a')).toEqual([]))
  })

  it('starts listening when a connection becomes ready after its server was verified', async () => {
    // Announced before a restart, so the restart owes the server no pull of its own.
    await listening()
    await vi.waitFor(() =>
      expect(rig.computer.db.db.prepare('SELECT 1 FROM paired_server_announced').get()).toBeTruthy()
    )
    rig.computer.runtime.stopOrchestrationFederationRelay()
    await vi.waitFor(() => expect(listeningClients(rig.server.runtime, 'install_a')).toEqual([]))

    // The restart's status read verifies the server, but its connection is not up yet.
    state.connected = false
    rig.computer.runtime.ensureOrchestrationFederationRelay()
    await vi.waitFor(() => expect(state.refused).toBe(1))
    await vi.waitFor(() =>
      expect(activePairedServerAsks(rig.computer.runtime, 'env_s')).toBeUndefined()
    )
    expect(listeningClients(rig.server.runtime, 'install_a')).toEqual([])

    state.connected = true
    for (const listener of ready) {
      listener('env_s')
    }

    await vi.waitFor(() =>
      expect(listeningClients(rig.server.runtime, 'install_a')).toHaveLength(1)
    )
    expect(readyOnlyPulls.at(-1)).toBe(true)
  })

  it('starts listening again when a connection becomes ready while its refused pull is still out', async () => {
    await listening()
    await vi.waitFor(() =>
      expect(rig.computer.db.db.prepare('SELECT 1 FROM paired_server_announced').get()).toBeTruthy()
    )
    rig.computer.runtime.stopOrchestrationFederationRelay()
    await vi.waitFor(() => expect(listeningClients(rig.server.runtime, 'install_a')).toEqual([]))

    let release = () => {}
    state.refusing = new Promise<void>((resolve) => (release = resolve))
    state.connected = false
    const ensure = vi.spyOn(PeerMailRelay.prototype, 'ensure')
    rig.computer.runtime.ensureOrchestrationFederationRelay()
    await vi.waitFor(() => expect(state.refused).toBe(1))
    ensure.mockClear()

    // Ready while the loop's pull is still being refused: the loop is running, so it takes the call.
    state.connected = true
    for (const listener of ready) {
      listener('env_s')
    }
    await vi.waitFor(() => expect(ensure).toHaveBeenCalledWith('env_s', { forceOnce: false }))
    release()

    await vi.waitFor(() =>
      expect(listeningClients(rig.server.runtime, 'install_a')).toHaveLength(1)
    )
  })
})
