import { describe, expect, it, vi } from 'vitest'
import type * as RecipientRouting from '../messaging/recipient-routing'
import {
  recordAnnouncedPairing,
  setPairedServerAccess
} from '../../../../orchestration/db/federation/paired-server-asks-store'
import { settleRemovedPairedServerAsks } from '../../../../orchestration/federation/paired-server-asks/paired-server-ask-removal'
import { usePairedServerRig } from './paired-server-rig.test-fixture'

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
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-mail-hold',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-status-line',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('../messaging/recipient-routing', async (importOriginal) =>
  (await import('../messaging/bot-recipient.test-fixture')).recipientRoutingMock(
    await importOriginal<typeof RecipientRouting>()
  )
)

// A paired server going away, however it goes: what waits on it is settled, its switch goes, and a
// server added back under the same id works at once.
describe('removing a paired server', () => {
  const rig = usePairedServerRig()
  const { state, call, listening, access } = rig

  it('keeps a switch cleared when its pairing was removed while this computer could not settle it', async () => {
    // Removed by the CLI, while offline or on an older build: its rows stay under the old pairing.
    const db = rig.computer.db
    setPairedServerAccess(db, {
      serverKey: 'fingerprint_s',
      environmentId: 'env_gone',
      state: 'allowed'
    })
    recordAnnouncedPairing(db, 'fingerprint_s', {
      environmentId: 'env_gone',
      pairingFingerprint: 'fingerprint_old',
      serverSeenFingerprint: 'seen_old'
    })

    // The same server, paired again under a new pairing.
    await listening()

    await vi.waitFor(async () =>
      expect(await call('pairedServerAsks.servers', {})).toMatchObject({
        servers: [{ environmentId: 'env_s', access: null }]
      })
    )
    expect(access()).toBeNull()
  })

  it('refuses a switch write still on its way when the server is removed', async () => {
    await listening()
    const runtime = rig.computer.runtime
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const resolveServer = runtime.parts.orchestration.resolveOrchestrationWorkerServer.bind(
      runtime.parts.orchestration
    )
    const resolving = vi
      .spyOn(runtime.parts.orchestration, 'resolveOrchestrationWorkerServer')
      .mockImplementationOnce(async (selector) => {
        await held
        return resolveServer(selector)
      })
    const write = call('pairedServerAsks.setServerAccess', {
      environmentId: 'env_s',
      allowed: true
    })
    await vi.waitFor(() => expect(resolving).toHaveBeenCalled())

    state.removed = true
    settleRemovedPairedServerAsks(runtime, 'env_s')
    release()

    await expect(write).rejects.toThrow('no longer paired')
    expect(access()).toBeNull()
  })
})
