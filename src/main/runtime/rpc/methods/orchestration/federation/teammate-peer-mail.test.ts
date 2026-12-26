// A teammate's computer and the computer that shares an agent with them, mailing each other's bots as
// paired computers do. The teammate's side lists and resolves the shared host through its real
// transport; each call reaches the host's dispatcher as the share's device, so the host admits it by
// the teammate rules a live share link stamps.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '../../../../../../shared/bot-runtime-capabilities'
import { setAppEnvironment } from '../../../../../../shared/app-lifecycle/app-environment'
import {
  setSharedHosts,
  type SharedHost
} from '../../../../../../shared/remote-runtime/pairing/shared-host-keys'
import type { OrcaRuntimeRpcServer } from '../../../server/runtime-rpc'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { createOrchestrationEnvironmentTransport } from '../../../../../ipc/runtime-environments/requests/orchestration-environment-transport'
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
import type * as SharedHostKeys from '../../../../../../shared/remote-runtime/pairing/shared-host-keys'
import {
  DOCS_CHAT,
  journals,
  RANGER_CHAT,
  RANGER_THREAD,
  withChat
} from '../messaging/bot-recipient.test-fixture'
import { runningTurnItems } from './sending-bot-turn.test-fixture'

vi.mock(
  '../../../../orchestration/federation/relay/federation-relay-scheduler',
  async (original) => ({
    ...(await original<object>()),
    federationRelayRetryDelayMs: () => 0
  })
)
// The one gate every reader of shared hosts passes, watched so a test can see a reader wait on it.
vi.mock('../../../../../../shared/remote-runtime/pairing/shared-host-keys', async (original) => {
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
    ownerName: 'Jinwoo',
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
    vi.spyOn(runtime.bots, 'list').mockReturnValue(bots)
    vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
      undefined
    )
    vi.spyOn(runtime, 'listAutomationRuns').mockReturnValue([])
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
      const status = owner.runtime.getStatus()
      return {
        id: 'status',
        ok: true,
        result: {
          ...status,
          capabilities: ownerCapabilities(status.capabilities ?? []),
          hostDescriptor: { installationId: 'install_owner' }
        },
        _meta: { runtimeId: owner.runtime.getRuntimeId() }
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
        callerScope: botShareCallerScopeOf(shareDevice, [BOTS_SHARE_WORKSPACES_CAPABILITY])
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
    registerKeptShares()
    withChat.mockReset()
    // Each person's Home of Ranger: the owner's and Dana's.
    withChat.mockImplementation((botId, of, work) =>
      work(botId === 'ranger' ? (of === 'owner' ? 'owner-home' : RANGER_CHAT) : DOCS_CHAT)
    )
    journals[DOCS_CHAT] = runningTurnItems(DANA_TYPED)
    owner = openSide("Jinwoo's MacBook", "Jinwoo's MacBook", [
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
        call: (selector, method, params) => callOwner(selector, method, params)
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
    dana.runtime.stopOrchestrationFederationRelay()
    owner.runtime.stopOrchestrationFederationRelay()
    dana.db.close()
    owner.db.close()
    setSharedHosts(null)
    delete journals[DOCS_CHAT]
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
    dana.runtime.ensureOrchestrationFederationRelay()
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
    await ask('Review this PR?')
    await vi.waitFor(() => expect(dana.db.inbox.getUnreadMessages(DOCS_HOME)).toHaveLength(1))
  })
})
