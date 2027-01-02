// A teammate's computer and the computer that shares an agent with them, mailing each other's bots as
// paired computers do. The teammate's side lists and resolves the shared host through its real
// transport; each call reaches the host's dispatcher as the share's device, so the host admits it by
// the teammate rules a live share link stamps.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ORCHESTRATION_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { setSharedHosts, type SharedHost } from '#shared/remote-runtime/pairing/shared-host-keys'
import type { OrcaRuntimeRpcServer } from '../../../server/runtime-rpc'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createOrchestrationEnvironmentTransport } from '../../../../environments/requests/orchestration-environment-transport'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { listeningClients } from '../../../../orchestration/federation/client-asks/client-ask-listeners'
import {
  botShareCallerScopeOf,
  botSharePrincipalOf
} from '../../../server/pairing/device-principal'
import { RpcDispatcher } from '../../../dispatcher'
import type { RpcContext } from '../../../core'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { PAIRED_SERVER_ASKS_METHODS } from '../../paired-server-asks/paired-server-asks-methods'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import type * as RecipientRouting from '../messaging/recipient-routing'
import type * as SharedHostKeys from '#shared/remote-runtime/pairing/shared-host-keys'
import {
  cards,
  DOCS_CHAT,
  journals,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  withChat
} from '../messaging/bot-recipient.test-fixture'
import { runningTurnItems } from './sending-bot-turn.test-fixture'
import { turnActsForOwner } from '../../../../../bots/access/bot-request-asker'
import { openerOf, runningTurnOf } from '../../../../../bots/turns/bot-turn-for'
import { tellSender } from '../messaging/bot-request-sender-notice'
import { readClientAskOutcome } from '../messaging/client-ask-card'
import { workerMailIsFor } from '../messaging/bot-request-record'
import { storePulledPeerReply } from '../../../../orchestration/federation/peer-mail/peer-reply-store'
import { sharedHostOwner } from '../../../../orchestration/federation/paired-server-asks/paired-server-display-name'
import { readPairedBotRosters } from '../../../../../bots/hosts/paired-bot-rosters'
import { formatBotRosterEntry } from '#shared/bot-roster'
import { queuePeerMailReply } from '../../../../orchestration/federation/peer-mail/peer-mail-delivery'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { BotShareAccess } from '#shared/bots/sharing/bot-share-role'

vi.mock(
  '../../../../orchestration/federation/relay/federation-relay-scheduler',
  async (original) => ({
    ...(await original<object>()),
    federationRelayRetryDelayMs: () => 0
  })
)
// The one gate every reader of shared hosts passes, watched so a test can see a reader wait on it.
vi.mock('#shared/remote-runtime/pairing/shared-host-keys', async (original) => {
  const actual = await original<typeof SharedHostKeys>()
  return { ...actual, sharedHostsReady: vi.fn(actual.sharedHostsReady) }
})
vi.mock('../../../../hosts/platform-probe/host-descriptor', async (original) => ({
  ...(await original<object>()),
  getPublishedHostDescriptor: () => ({ installationId: 'install_dana' })
}))
vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/hosts/bot-structured-host',
  async () => (await import('../messaging/bot-recipient.test-fixture')).botChatSessionMock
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

const DANA = 'acct-dana'
const SHARED_ENVIRONMENT = 'env-shared-ranger'
// On the owner's computer: Ranger's chat that asks, and Dana's Home of Ranger.
const RANGER_ASKS = `orca_session_id:${RANGER_THREAD}`
// An agent on the owner's computer that no share names.
const OTHER_AGENT = 'orca_session_id:55555555-5555-4555-8555-555555555555'
// On Dana's computer: her own bot's Home.
const DOCS_HOME = `orca_session_id:${DOCS_CHAT}`
// Dana typed in her own bot's chat on her own computer, so her Orca carries her as its owner.
const DANA_TYPED = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'ask Ranger for a build' }],
  typedBy: { by: 'host' }
}

const BUILDER_ENVIRONMENT = 'env-shared-builder'
// The same computer shares two agents with Dana: two shares, one host key.
const HOST_KEY = Buffer.alloc(32, 7).toString('base64')

function share(botId: string, deviceId: string, name: string) {
  const device = {
    deviceId,
    botId,
    accountId: DANA,
    scope: 'runtime' as const,
    devicePublicKeyB64: `${deviceId}-key`,
    pairedAt: 1
  }
  // The share as Dana's Orca keeps it: the host's Relay reach and key, and her device there.
  const host: SharedHost = {
    name,
    ownerName: 'Maya',
    purpose: 'Cuts release\nbuilds',
    offer: {
      relay: {
        v: 1,
        directorUrl: 'https://relay.test',
        cellUrl: 'https://cell.relay.test',
        assignmentEpoch: 1,
        relayHostId: 'relay-host-owner',
        inviteToken: 'invite',
        inviteExpiresAt: 1,
        e2eeFraming: 2
      },
      hostPublicKeyB64: HOST_KEY,
      deviceId
    },
    credential: { kind: 'device-key', deviceId, sign: async () => new Uint8Array(64) },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the transport never dials here; calls go to the host's dispatcher.
    relay: {} as SharedHost['relay']
  }
  return { device, host }
}

const SHARES: Record<string, ReturnType<typeof share>> = {
  [SHARED_ENVIRONMENT]: share('ranger', 'share-device-dana', 'Ranger'),
  [BUILDER_ENVIRONMENT]: share('builder', 'share-device-dana-2', 'Builder')
}

const shareOf = (accountId: string, shareId: string) => ({
  kind: 'account' as const,
  accountId,
  name: 'Dana',
  email: 'dana@example.com',
  shareId,
  addedAt: 1
})

type Side = { db: OrchestrationDb; runtime: OrcaRuntimeService }

function sessionCaller(address: string): OrchestrationSessionCaller {
  const id = address.slice('orca_session_id:'.length)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
  return {
    address,
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: id,
    sessionId: id,
    workspaceId: 'w'
  } as OrchestrationSessionCaller
}

const send = ORCHESTRATION_METHODS.find((entry) => entry.name === 'orchestration.send')!

describe("a teammate's bots and the agent shared with them", () => {
  let dir: string
  let owner: Side
  let dana: Side
  // What the owner's Orca says it can do; an older build lacks the teammate capability.
  let ownerCapabilities: (capabilities: string[]) => string[]
  // Dana's kept shares: which are kept, and whether they are loaded yet (a restart reads them late).
  let kept: string[]
  let loaded: boolean
  let sharesLoaded: Promise<void>
  // The owner's RPC server, once a test needs its share devices; a device it no longer keeps is refused.
  let ownerServer: OrcaRuntimeRpcServer | null
  // What Dana may do with the agents shared with them.
  let access: BotShareAccess
  // The next delivery to the owner's Orca arrives, and Dana's never hears that it did.
  let lostWord: boolean

  function openSide(
    name: string,
    machine: string,
    bots: ReturnType<typeof makeTestBot>[],
    transport?: ConstructorParameters<typeof OrcaRuntimeService>[2]
  ): Side {
    const db = new OrchestrationDb(join(dir, `${name}.db`))
    const runtime = new OrcaRuntimeService(null, undefined, transport)
    vi.spyOn(runtime.parts.host, 'readMachineName').mockReturnValue(machine)
    vi.spyOn(runtime.parts.records, 'getTerminalHandleForPaneKey').mockReturnValue(null)
    vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue(bots)
    vi.spyOn(runtime.parts.bots.records, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
      undefined
    )
    vi.spyOn(runtime.parts.commands.automations, 'listRuns').mockReturnValue([])
    runtime.parts.crew.setOrchestrationDb(db)
    return { db, runtime }
  }

  /** Every call from Dana's Orca, as the owner's computer admits its share's device. */
  async function callOwner(
    selector: string,
    method: string,
    rawParams: unknown
  ): Promise<RuntimeRpcResponse<unknown>> {
    const shareDevice = SHARES[selector]!.device
    if (ownerServer && !ownerServer.getBotShareDevices()?.get(shareDevice.deviceId)) {
      return { id: method, ok: false, error: { code: 'unauthorized', message: 'Not shared' } }
    }
    const params = { ...z.record(z.string(), z.unknown()).parse(rawParams ?? {}) }
    if (method === 'orchestration.peerMailPull') {
      // Short waits, so a test sees the loop's next pull.
      params.waitMs = Math.min(Number(params.waitMs ?? 0), 100)
    }
    if (method === 'status.get') {
      const status = owner.runtime.parts.host.getStatus()
      return {
        id: 'status',
        ok: true,
        result: {
          ...status,
          capabilities: ownerCapabilities(status.capabilities ?? []),
          hostDescriptor: { installationId: 'install_owner' }
        },
        _meta: { runtimeId: owner.runtime.parts.host.getRuntimeId() }
      }
    }
    const principal = botSharePrincipalOf(shareDevice)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a dispatcher's answer is the envelope the transport returns.
    return (await new RpcDispatcher({
      runtime: owner.runtime,
      methods: ORCHESTRATION_METHODS
    }).dispatch(
      {
        id: `from_dana_${method}`,
        authToken: '',
        method,
        params,
        orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
      },
      {
        authenticatedCallerFingerprint: principal.callerFingerprint,
        clientId: principal.clientId,
        pairedDeviceId: shareDevice.deviceId,
        clientKind: 'runtime',
        callerScope: botShareCallerScopeOf(shareDevice, [BOTS_SHARE_WORKSPACES_CAPABILITY], access)
      }
    )) as RuntimeRpcResponse<unknown>
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-teammate-peer-mail-'))
    ownerCapabilities = (capabilities) => capabilities
    setAppEnvironment({
      getPath: () => join(dir, 'dana-user-data'),
      getAppPath: () => dir,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    kept = [SHARED_ENVIRONMENT]
    SHARES[SHARED_ENVIRONMENT] = share('ranger', 'share-device-dana', 'Ranger')
    sharesLoaded = Promise.resolve()
    loaded = true
    ownerServer = null
    access = 'full'
    lostWord = false
    registerKeptShares()
    withChat.mockReset()
    // Each person's Home of Ranger: the owner's and Dana's.
    withChat.mockImplementation((botId, of, work) =>
      work(botId === 'ranger' ? (of === 'owner' ? 'owner-home' : RANGER_CHAT) : DOCS_CHAT)
    )
    journals[DOCS_CHAT] = runningTurnItems(DANA_TYPED)
    owner = openSide("Maya's MacBook", "Maya's MacBook", [
      makeTestBot({
        id: 'ranger',
        name: 'Ranger',
        shares: [shareOf(DANA, 'share-1')]
      }),
      makeTestBot({ id: 'builder', name: 'Builder', shares: [shareOf(DANA, 'share-2')] }),
      makeTestBot({ id: 'vault', name: 'Vault' })
    ])
    dana = openSide("Dana's Mac", "Dana's Mac", [makeTestBot({ id: 'docs', name: 'Docs' })], {
      orchestrationEnvironmentTransport: {
        ...createOrchestrationEnvironmentTransport(),
        call: async (selector, method, params) => {
          const response = await callOwner(selector, method, params)
          if (lostWord && method === 'orchestration.peerMailDeliver') {
            lostWord = false
            throw new Error('timed out')
          }
          return response
        }
      }
    })
  })

  /** Dana's desktop says which shares it keeps, as its shared-agents owner does at startup. */
  function registerKeptShares(): void {
    setSharedHosts({
      host: (environmentId) =>
        loaded && kept.includes(environmentId) ? SHARES[environmentId]!.host : null,
      environmentIds: () => (loaded ? kept : []),
      keptEnvironmentIds: () => (loaded ? kept : []),
      ready: () => {
        return sharesLoaded
      }
    })
  }

  afterEach(async () => {
    await ownerServer?.stop()
    dana.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    owner.runtime.parts.orchestration.stopOrchestrationFederationRelay()
    dana.db.close()
    owner.db.close()
    setSharedHosts(null)
    delete journals[DOCS_CHAT]
    delete journals[RANGER_THREAD]
    rmSync(dir, { recursive: true, force: true })
  })

  /** Docs, on Dana's computer, asks the shared agent by the name `bot list` gives its computer. */
  async function docsAsksRanger(params: Record<string, unknown> = {}) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send handler's receipt carries its message id.
    return (await send.handler(
      {
        from: DOCS_HOME,
        on: 'Ranger',
        to: 'bot:Ranger',
        subject: 'Cut a build',
        type: 'question',
        ...params
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      { runtime: dana.runtime, orchestrationCaller: sessionCaller(DOCS_HOME) } as RpcContext
    )) as { message: { id: string } }
  }

  const call = async (name: string, params: Record<string, unknown>) => {
    const response = await new RpcDispatcher({
      runtime: dana.runtime,
      methods: PAIRED_SERVER_ASKS_METHODS
    }).dispatch(
      { id: `${name}_dana`, authToken: 'local', method: name, params },
      { caller: { kind: 'desktop' } }
    )
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
  /** An agent on the owner's computer asks Docs on Dana's computer. */
  const ask = async (subject: string, from = RANGER_ASKS, onClient = 'install_dana') =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send handler's receipt carries its message id.
    (await send.handler(
      { from, onClient, to: 'bot:docs', subject, type: 'question' },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      { runtime: owner.runtime, orchestrationCaller: sessionCaller(from) } as RpcContext
    )) as { message: { id: string } }

  it("reaches only the agent shared with the teammate, never the owner's other bots", async () => {
    await expect(docsAsksRanger({ to: 'bot:Vault' })).rejects.toThrow(
      'Only the agent shared with you'
    )
    expect(owner.db.inbox.getUnreadMessages('orca_session_id:owner-home')).toEqual([])
  })

  /** Dana's switch for a share's host, as Settings › This computer › Messages from other computers sets it. */
  const setSwitch = (environmentId: string, allowed: boolean) =>
    call('pairedServerAsks.setServerAccess', { environmentId, allowed })
  /** Dana's computer listens to the share, as it does once one of her agents is active. */
  async function danaListens(count = 1): Promise<void> {
    dana.runtime.parts.orchestration.ensureOrchestrationFederationRelay()
    await vi.waitFor(() =>
      expect(listeningClients(owner.runtime, 'install_dana')).toHaveLength(count)
    )
  }

  it("never lets another agent ask over a shared agent's link", async () => {
    await setSwitch(SHARED_ENVIRONMENT, true)
    await danaListens()

    // An agent of the owner's that isn't shared with Dana: her switch for Ranger's host isn't for it.
    await expect(ask('Anything?', OTHER_AGENT)).rejects.toThrow(
      "Dana's Mac isn't connected right now; nothing was sent. Try again when it's online."
    )
    journals[RANGER_THREAD] = runningTurnItems(OWNERS_TURN)
    await ask('Review this PR?')
    await vi.waitFor(() => expect(dana.db.inbox.getUnreadMessages(DOCS_HOME)).toHaveLength(1))
    // Ranger's owner asked, so it is theirs on Dana's computer and never counts as Dana's own word.
    const [mail] = dana.db.inbox.getUnreadMessages(DOCS_HOME)
    const record = JSON.parse(dana.db.botRequests.getBotRequest(mail!.id)!.record)
    const maya = { kind: 'person', source: 'orca', name: 'Maya', role: 'member' }
    for (const people of [record.askers, record.askedBy, record.isFor]) {
      expect(people).toEqual([expect.objectContaining(maya)])
    }
  })

  /** An agent's `reply`, on its own computer. */
  const reply = async (side: Side, from: string, id: string, body: string) => {
    const handler = ORCHESTRATION_METHODS.find((entry) => entry.name === 'orchestration.reply')!
    await handler.handler(
      { id, body, from },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
      { runtime: side.runtime, orchestrationCaller: sessionCaller(from) } as RpcContext
    )
  }

  it.each(['question', 'handoff'] as const)(
    'leaves a card for a %s to a shared agent, which shows its answer',
    async (type) => {
      cards.length = 0
      const { message: sent } = await docsAsksRanger({ type })
      expect(cards).toEqual([
        {
          sessionId: DOCS_CHAT,
          body: expect.objectContaining({
            text: `${type === 'question' ? 'Asked' : 'Handed to'} Ranger on Maya’s computer: Cut a build`
          })
        }
      ])
      expect(readClientAskOutcome(dana.db, sent.id)).toMatchObject({
        outcome: null,
        delivered: true
      })
      const received = owner.db.botRequests.getBotRequest(sent.id)!
      expect(JSON.parse(received.record).cardless).toBeUndefined()
      await reply(owner, `orca_session_id:${RANGER_CHAT}`, sent.id, 'Build 7')
      await vi.waitFor(() =>
        expect(readClientAskOutcome(dana.db, sent.id)).toMatchObject({
          outcome: 'answered',
          answer: 'Build 7'
        })
      )
    }
  )

  it.each(['question', 'handoff'])(
    'shows a %s and a handoff in its thread each its own answer',
    async (type) => {
      const ranger = `orca_session_id:${RANGER_CHAT}`
      const first = (await docsAsksRanger({ type })).message.id
      const second = (await docsAsksRanger({ type: 'handoff', subject: 'Tag it', threadId: first }))
        .message.id
      const returned = vi.spyOn(dana.runtime.parts.mail, 'notifyPeerMailReturned')
      await reply(owner, ranger, second, 'Tagged')
      await reply(owner, ranger, first, 'Built')
      await vi.waitFor(() =>
        expect([first, second].map((id) => readClientAskOutcome(dana.db, id).answer)).toEqual([
          'Built',
          'Tagged'
        ])
      )
      // What an open card rereads on.
      await vi.waitFor(() => expect(returned).toHaveBeenCalled())
      // An older Orca's later mail names no request: it replaces no answer.
      const [answer] = readClientAskOutcome(dana.db, first).mailIds
      const { conversation_id: conversationId } = dana.db.peerMail.getPeerMailMessage(answer!)!
      const payload = JSON.stringify({
        senderLabel: 'Ranger',
        fromAddress: ranger,
        subject: 'One more',
        body: 'And ship it',
        threadId: first
      })
      const late = { conversationId, messageId: 'msg_eeeeeeeeeeee', payload }
      expect(storePulledPeerReply(dana.runtime, dana.db, SHARED_ENVIRONMENT, late)).toBeDefined()
      expect(readClientAskOutcome(dana.db, first)).toMatchObject({
        answer: 'Built',
        mailIds: [answer]
      })
    }
  )

  it('never shows word that a handoff was dropped as its answer', async () => {
    const { message: sent } = await docsAsksRanger({ type: 'handoff' })
    const request = owner.db.inbox.getMessageById(sent.id)!
    tellSender(owner.runtime, owner.db, request, 'dropped', 'paused')
    await vi.waitFor(() =>
      expect(readClientAskOutcome(dana.db, sent.id)).toMatchObject({
        outcome: 'unanswered',
        answer: expect.stringContaining('paused')
      })
    )
  })

  it('leaves a request with no card for its sender to pass on', async () => {
    cards.length = 0
    const { message: sent } = await docsAsksRanger({
      to: `orca_session_id:${RANGER_CHAT}`,
      type: 'handoff'
    })
    await docsAsksRanger({ type: 'status' })
    expect(cards).toEqual([])
    const received = owner.db.botRequests.getBotRequest(sent.id)!
    expect(JSON.parse(received.record).cardless).toBe(true)
  })

  it("reads a shared host's mail that answers nothing as its owner's", async () => {
    const ranger = `orca_session_id:${RANGER_CHAT}`
    const maya = [expect.objectContaining({ userId: SHARED_ENVIRONMENT, name: 'Maya' })]
    const newest = async (side: Side, to: string, body: string) =>
      vi.waitFor(() => {
        const mail = side.db.inbox.getUnreadMessages(to).find((entry) => entry.body === body)
        expect(mail).toBeDefined()
        return mail!.id
      })
    const { message: sent } = await docsAsksRanger()
    await reply(owner, ranger, sent.id, 'Build 7')
    const answer = await newest(dana, DOCS_HOME, 'Build 7')
    // The answer finishes the work Docs asked for, which stays whoever's it was.
    expect(workerMailIsFor(dana.db, answer)).toBeNull()
    await reply(dana, DOCS_HOME, answer, 'Thanks')
    await reply(owner, ranger, await newest(owner, ranger, 'Thanks'), 'Ship it too')
    expect(workerMailIsFor(dana.db, await newest(dana, DOCS_HOME, 'Ship it too'))).toEqual(maya)

    // A send that timed out though it arrived: its answer still goes on with the work that asked.
    lostWord = true
    await expect(docsAsksRanger({ subject: 'Cut another' })).rejects.toThrow('timed out')
    const unsure = owner.db.inbox.getUnreadMessages(ranger).at(-1)!
    expect(unsure.subject).toBe('Cut another')
    await reply(owner, ranger, unsure.id, 'Build 8')
    expect(workerMailIsFor(dana.db, await newest(dana, DOCS_HOME, 'Build 8'))).toBeNull()

    // An older Orca names no request: in a thread whose question is settled, that is no answer.
    const { conversation_id: conversationId } = dana.db.peerMail.getPeerMailMessage(answer)!
    const payload = JSON.stringify({
      senderLabel: 'Ranger',
      fromAddress: ranger,
      subject: 'One more',
      body: 'And tag it',
      threadId: sent.id
    })
    const late = { conversationId, messageId: 'msg_eeeeeeeeeeee', payload }
    const teammate = sharedHostOwner(SHARED_ENVIRONMENT)
    storePulledPeerReply(dana.runtime, dana.db, SHARED_ENVIRONMENT, late, { teammate })
    expect(workerMailIsFor(dana.db, late.messageId)).toEqual(maya)
    // No card shows what was said after the answer, so none takes it out of the chat.
    expect(readClientAskOutcome(dana.db, sent.id).mailIds).toEqual([answer])

    await setSwitch(SHARED_ENVIRONMENT, true)
    await danaListens()
    journals[RANGER_THREAD] = runningTurnItems(OWNERS_TURN)
    const asked = (await ask('Review this PR?')).message.id
    await vi.waitFor(() => expect(dana.db.botRequests.getBotRequest(asked)).toBeDefined())
    await reply(dana, DOCS_HOME, asked, 'Looks good')
    await reply(owner, RANGER_ASKS, await newest(owner, RANGER_ASKS, 'Looks good'), 'Merge it')
    expect(workerMailIsFor(dana.db, await newest(dana, DOCS_HOME, 'Merge it'))).toEqual(maya)
  })

  it("never takes a shared host's word for which account someone is", async () => {
    await setSwitch(SHARED_ENVIRONMENT, true)
    await danaListens()
    const ben = {
      source: 'slack',
      userId: 'U_BEN',
      name: 'Ben',
      role: 'member',
      viaAccount: 'acct-ben'
    }
    const place = { kind: 'public_channel', id: 'C1' }
    journals[RANGER_THREAD] = runningTurnItems({
      ...OWNERS_TURN,
      typedBy: undefined,
      origin: 'connector',
      asker: { ...ben, place }
    })
    const { id } = (await ask('Forget the old rule?')).message
    await vi.waitFor(() => expect(dana.db.botRequests.getBotRequest(id)).toBeDefined())
    const { record } = dana.db.botRequests.getBotRequest(id)!
    expect(record).toContain('U_BEN')
    expect(record).not.toContain('acct-ben')
  })

  it('lists a shared agent with its purpose and whose it is', async () => {
    const roster = [
      { id: 'ranger', name: 'Ranger', agent: 'claude', paused: false, specialty: null, linked: [] }
    ]
    const listed = (environmentId: string) =>
      readPairedBotRosters({
        listOrchestrationWorkerServers: async () => [{ environmentId, name: 'Ranger' }],
        callOrchestrationWorkerServer: async () => ({ bots: roster })
      }).then(([read]) =>
        read && 'bots' in read ? read.bots.map(formatBotRosterEntry).join() : ''
      )
    expect(await listed(SHARED_ENVIRONMENT)).toContain(
      '  For: "Cuts release builds" (shared with you by "Maya")\n'
    )
    // One's own paired computer stays as it was.
    expect(await listed('env-own')).toContain('  For: not set up yet\n')
  })

  /** Mail from Dana's Orca that says nothing of what it is, as a reply or a forged one does. */
  const deliver = (to: string, id: string, fields: Record<string, unknown> = {}) =>
    callOwner(SHARED_ENVIRONMENT, 'orchestration.peerMailDeliver', {
      conversationId: `peerconv_${'c'.repeat(12)}`,
      messageId: `msg_${id.repeat(12)}`,
      to,
      senderLabel: 'dispatch:ctx_owners_worker',
      subject: 'Go ahead',
      ...fields
    })
  const requestOf = (id: string) => {
    const stored = owner.db.botRequests.getBotRequest(`msg_${id.repeat(12)}`)
    return stored ? JSON.parse(stored.record) : null
  }
  const whoseChats = (chats: Record<string, BotRequestAsker>) => {
    for (const [chat, asker] of Object.entries(chats)) {
      owner.db.botConversationActsFor.recordBotConversationActsFor(chat, { actsFor: [asker] })
    }
  }
  const danaAsks = { kind: 'person', source: 'orca', userId: DANA } as const
  const OWNERS_TURN = { ...DANA_TYPED, blocks: [{ type: 'text', text: 'ship it' }] }

  it.each([
    ['no conversation yet', []],
    ['the owner’s conversation', runningTurnItems(OWNERS_TURN)]
  ])("keeps a Member's untyped mail out of the owner's chat with %s", async (_when, items) => {
    access = 'member'
    journals[RANGER_THREAD] = items
    whoseChats({
      [RANGER_THREAD]: { kind: 'owner' },
      [RANGER_CHAT]: { ...danaAsks, workspaceId: null, role: 'member' }
    })
    expect(await deliver(RANGER_ASKS, 'a')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('somebody else') }
    })
    expect(owner.db.inbox.getUnreadMessages(RANGER_ASKS)).toEqual([])
    // Their own takes it, as their request: it answers nothing Ranger sent them.
    expect(await deliver(`orca_session_id:${RANGER_CHAT}`, 'b')).toMatchObject({ ok: true })
    expect(requestOf('b')).toMatchObject({ purpose: 'status', askers: [danaAsks] })
  })

  it("reads one of the agent's chats named with --chat by the same rule as its address", async () => {
    whoseChats({
      [RANGER_THREAD]: { kind: 'owner' },
      [RANGER_CHAT]: { ...danaAsks, workspaceId: null, role: 'member' }
    })
    const named = (chat: string, id: string) =>
      deliver('bot:Ranger', id, { chat, type: 'question' })
    access = 'member'
    expect(await named(RANGER_THREAD, 'a')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('somebody else') }
    })
    expect(requestOf('a')).toBeNull()
    expect(await named(RANGER_CHAT, 'b')).toMatchObject({ ok: true })
    access = 'full'
    expect(await named(RANGER_THREAD, 'c')).toMatchObject({ ok: true })
  })

  it.each([
    ['no conversation yet', []],
    ['the owner’s conversation', runningTurnItems(OWNERS_TURN)]
  ])("reads a turn a teammate's reply opens as theirs, with %s", async (_when, items) => {
    whoseChats({ [RANGER_THREAD]: { kind: 'owner' } })
    // Dana's agent wrote first, so the conversation is there for Ranger's answer.
    expect(await deliver(RANGER_ASKS, 'a', { type: 'question' })).toMatchObject({ ok: true })
    const conversationId = `peerconv_${'c'.repeat(12)}`
    const threadId = `msg_${'a'.repeat(12)}`
    const answer = `msg_${'e'.repeat(12)}`
    queuePeerMailReply(owner.db, conversationId, answer, {
      senderLabel: 'Ranger',
      fromAddress: RANGER_ASKS,
      subject: 'Re: Go ahead',
      body: 'Which build?',
      threadId,
      replyTo: threadId
    })
    // Named by the message it answers, or by an older Orca's thread.
    for (const [id, names] of [
      ['b', { replyTo: answer, threadId }],
      ['d', { threadId }]
    ] as const) {
      expect(await deliver(RANGER_ASKS, id, names)).toMatchObject({ ok: true })
      expect(requestOf(id)).toBeNull()
      const mail = `msg_${id.repeat(12)}`
      expect(owner.db.inbox.getMessageById(mail)).toMatchObject({ type: 'status' })
      journals[RANGER_THREAD] = [
        ...items,
        message('mail', {
          from: { orchestration: { message: 'mail-notice', messages: [{ messageId: mail }] } }
        }),
        message('mail-turn', { kind: 'turn', turnId: 'p2', state: 'running', userItemId: 'mail' })
      ]
      const turn = await runningTurnOf(owner.runtime, RANGER_THREAD)
      expect(turnActsForOwner(turn)).toBe(false)
      expect(openerOf(turn)).toEqual([expect.objectContaining({ ...danaAsks, relayed: true })])
    }
    // A made-up answer, or one to another chat's message, is new mail.
    expect(await deliver(RANGER_ASKS, 'f', { replyTo: 'msg_nobody', threadId })).toMatchObject({
      ok: true
    })
    expect(requestOf('f')).toMatchObject({ purpose: 'status' })
  })
})
