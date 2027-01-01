import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { installFakeAppEnvironment } from '../../../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import {
  BOT_CREATE_OFFER_DESTINATION_FRAME_KIND,
  BOT_CREATE_OFFER_DESTINATION_NO_GREETING_FRAME_KIND,
  botCreateOfferBody,
  botCreateOfferOf
} from '#shared/bots/create/bot-proposal'
import { nativeChatBotCardOf } from '#shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { BotRemoteOfferReservation } from '#shared/rpc-contract/bot-remote-offer-params'
import { BotController } from '../../../../../bots/core/bot-controller'
import { deleteAutomationsOfBot } from '../../../../../bots/automations/bot-automations-removal'
import { type botHomeFolder, localBotHomeFilesystem } from '../../../../../bots/workspaces/bot-home'
import { Store } from '../../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../../persistence/persistence-test-harness'
import type { StructuredSessionTurnOutcome } from '../../../../orchestration/turn-delivery/send-agent-turn'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { RpcDispatcher } from '../../../dispatcher'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../../../callers/rpc-caller-identity'
import type { RpcDispatchStreamingOptions } from '../../../dispatch/dispatcher-stream-options'
import { BOT_CREATE_METHOD } from '../roster/bots-create'
import { BOT_CREATE_OFFER_METHOD } from './create-offer'
import { BOT_REMOTE_OFFER_METHODS } from './remote-offers'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

const { sendToChat, admitted } = vi.hoisted(() => ({
  sendToChat: vi.fn<(botId: string) => Promise<{ outcome: StructuredSessionTurnOutcome }>>(),
  admitted: {
    outcome: {
      kind: 'sent',
      clientMessageId: 'first',
      commandFingerprint: 'first',
      submission: undefined
    }
  } as const
}))
const homes = new AsyncLocalStorage<string>()
vi.mock('../../../../../bots/workspaces/bot-home', async (importOriginal) => {
  const original = await importOriginal<{ botHomeFolder: typeof botHomeFolder }>()
  return {
    ...original,
    botsRootFolder: () => homes.getStore(),
    botHomeFolder: (bot: Parameters<typeof botHomeFolder>[0], root?: string) =>
      original.botHomeFolder(bot, root ?? homes.getStore())
  }
})
vi.mock('../../../../../bots/chats/bot-chat-session', () => ({
  runtimeBotChats: () => ({ sendToChat }),
  requireStructuredHost: async () => ({
    journalReads: async () => ({
      sendFingerprints: async () => [{ clientMessageId: 'first', fingerprint: 'first' }]
    })
  })
}))

const SOURCE_ID = 'a3726ef1-0613-47a4-831c-ce0764261a9e'
const DESTINATION_ID = 'bc7a8696-8465-4f75-b359-2ae9906c08d1'
const sourceBot = makeTestBot()
const offer = { botId: sourceBot.id, offerId: 'offer-1' }
const create = { name: 'Release reader', agent: 'codex' } as const
const template = { ...create, fromTemplate: { id: 'ci-failures', skills: ['ci-failure-triage'] } }

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-paired-offer-'))
  installFakeAppEnvironment({ getPath: () => root })
  sendToChat.mockReset().mockResolvedValue(admitted)
})
afterEach(async () => {
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

function host(role: 'source' | 'destination', filesystem = localBotHomeFilesystem) {
  const dir = join(root, role)
  const home = join(dir, 'Bots')
  const store = createSqliteTestStore(Store, { dataFile: join(dir, 'orca-data.json') })
  const runtime = new OrcaRuntimeService(store)
  const id = role === 'source' ? SOURCE_ID : DESTINATION_ID
  vi.spyOn(runtime.parts.host, 'readStoreInstallationId').mockResolvedValue(id)
  const createFolderWorkspace = vi.fn(
    async (input: Parameters<typeof store.createFolderWorkspace>[0]) =>
      store.createFolderWorkspace(input)
  )
  const bots = new BotController({
    getStore: () => store,
    notifyBotsWritten: () => {},
    createFolderWorkspace,
    deleteFolderWorkspace: async (id) => store.removeFolderWorkspace(id),
    deleteBotAutomations: (botId) =>
      deleteAutomationsOfBot(store.listAutomations(), botId, (id) =>
        runtime.parts.commands.automations.delete(id)
      ),
    botsRoot: () => home,
    slackIconsRoot: () => join(dir, 'bot-slack-icons'),
    shareRolesFile: () => join(dir, 'bot-share-roles.json'),
    filesystem
  })
  Object.assign(runtime.parts.bots, { records: bots })
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [...BOT_REMOTE_OFFER_METHODS, BOT_CREATE_METHOD, BOT_CREATE_OFFER_METHOD]
  })
  const owner =
    role === 'source'
      ? { caller: DESKTOP_RPC_CALLER }
      : ({
          callerScope: { kind: 'runtime-paired', grants: [] },
          pairedDeviceId: 'owner-pairing'
        } as const)
  const rpc = (method: string, params: unknown, caller: RpcDispatchStreamingOptions = owner) =>
    homes.run(home, () =>
      dispatcher.dispatch({ id: method, authToken: 'fixture', method, params }, caller)
    )
  const call = async (method: string, params: unknown) => {
    const response = await rpc(method, params)
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
  return { bots, store, runtime, rpc, call, home, createFolderWorkspace }
}

async function pairedHosts(filesystem?: typeof localBotHomeFilesystem) {
  const source = host('source')
  const destination = host('destination', filesystem)
  source.store.saveBot(sourceBot)
  await source.store.flushPendingOrThrowAsync()
  const reserve = async (approved: unknown = create) =>
    z.object({ reservation: BotRemoteOfferReservation }).parse(
      await source.call('bots.offer.reserve', {
        offer,
        destinationInstallationId: DESTINATION_ID,
        create: approved
      })
    ).reservation
  return { source, destination, reserve }
}

describe('paired bot offer acceptance', () => {
  it('survives either host restarting and a lost create reply, and settles deletion without reopening', async () => {
    const { source, destination, reserve } = await pairedHosts()
    const [reservation, duplicate] = await Promise.all([reserve(template), reserve(template)])
    expect(duplicate).toEqual(reservation)
    const savedProposer = readPersistedState(join(dirname(source.home), 'orca-data.json')).bots?.[0]
    expect(savedProposer?.acceptedOffers).toEqual([
      { offerId: offer.offerId, botId: reservation.attemptId }
    ])
    await source.store.freezeWritesAsync()
    const restartedSource = host('source')
    expect(await restartedSource.call('bots.offer.reservation', offer)).toEqual({ reservation })
    await expect(
      restartedSource.call('bots.create', { ...create, fromOffer: offer })
    ).rejects.toThrow()

    const submit = { reservation, create: template }
    const persistedHome = Promise.withResolvers<string | null | undefined>()
    sendToChat.mockImplementationOnce(async (id) => {
      await destination.bots.setHome(id, 'owner', {
        sessionId: 'first-run-home',
        agent: 'claude'
      })
      const saved = readPersistedState(join(dirname(destination.home), 'orca-data.json'))
      persistedHome.resolve(saved.bots?.find((bot) => bot.id === id)?.chatSessionId)
      return admitted
    })
    const [, duplicateClick] = await Promise.all([
      destination.call('bots.offer.create', submit),
      destination.call('bots.offer.create', submit)
    ])
    const [created] = destination.bots.list()
    const receipt = { reservation, result: { state: 'created', botId: created.id } }
    expect(duplicateClick).toEqual(receipt)
    expect(destination.bots.list().map(({ id }) => id)).toEqual([created.id])
    expect(destination.store.listAutomations().map(({ enabled }) => enabled)).toEqual([false])
    expect(sendToChat).toHaveBeenCalledTimes(1)
    expect(await persistedHome.promise).toBe('first-run-home')
    await destination.store.freezeWritesAsync()

    const restartedDestination = host('destination')
    expect(await restartedDestination.call('bots.offer.lookup', reservation)).toEqual(receipt)
    expect(await restartedSource.call('bots.offer.settle', receipt)).toEqual(receipt)
    expect(restartedSource.bots.list().map(({ id }) => id)).toEqual([sourceBot.id])
    await restartedDestination.bots.delete({ botId: created.id, deleteFolder: true })
    const deleted = { reservation, result: { state: 'deleted', botId: created.id } }
    expect(await restartedDestination.call('bots.offer.create', submit)).toEqual(deleted)
    expect(await restartedSource.call('bots.offer.settle', deleted)).toEqual(deleted)
    expect(await restartedSource.call('bots.offer.settle', receipt)).toEqual(deleted)
    expect(sendToChat).toHaveBeenCalledTimes(1)
  })

  it('rolls back an incomplete template and fences delayed submits before permitting a local retry', async () => {
    const { source, destination, reserve } = await pairedHosts()
    const reservation = await reserve(template)
    const createSchedule = destination.runtime.parts.commands.automations.create.bind(
      destination.runtime.parts.commands.automations
    )
    const readWorkspaces = destination.store.getFolderWorkspaces.bind(destination.store)
    let siblingId: string | undefined
    vi.spyOn(destination.runtime.parts.commands.automations, 'create').mockImplementationOnce(
      async (...args) => {
        expect(destination.store.getBots()).toEqual([])
        expect(destination.store.getBotsIncludingPending()).toHaveLength(1)
        await createSchedule(...args)
        const [workspace] = readWorkspaces()
        siblingId = destination.store.createFolderWorkspace(workspace).id
        vi.spyOn(destination.store, 'getFolderWorkspaces').mockImplementation(() =>
          readWorkspaces().toReversed()
        )
        throw new Error('schedule failed')
      }
    )
    await expect(
      destination.call('bots.offer.create', { reservation, create: template })
    ).rejects.toThrow('schedule failed')
    expect(destination.store.getBotsIncludingPending()).toEqual([])
    expect(destination.store.listAutomations()).toEqual([])
    expect(destination.store.getFolderWorkspaces().map(({ id }) => id)).toEqual([siblingId])
    expect(readdirSync(destination.home)).toEqual([])
    expect(sendToChat).not.toHaveBeenCalled()
    await expect(source.call('bots.create', { ...create, fromOffer: offer })).rejects.toThrow()
    const abandoned = { reservation, result: { state: 'abandoned' } }
    expect(await destination.call('bots.offer.lookup', reservation)).toEqual(abandoned)
    await destination.store.freezeWritesAsync()
    const restarted = host('destination')
    expect(await restarted.call('bots.offer.abandon', reservation)).toEqual(abandoned)
    expect(await source.call('bots.offer.settle', abandoned)).toBeNull()
    const local = await source.call('bots.create', { ...create, fromOffer: offer })
    expect(await source.call('bots.create', { ...create, fromOffer: offer })).toEqual(local)
    expect(await restarted.call('bots.offer.create', { reservation, create: template })).toEqual(
      abandoned
    )
    expect(source.bots.list().map(({ name }) => name)).toEqual([sourceBot.name, create.name])
  })

  it('finishes interrupted template rollback after restart', async () => {
    const { destination, reserve } = await pairedHosts()
    const reservation = await reserve(template)
    const submit = { reservation, create: template }
    vi.spyOn(destination.runtime.parts.commands.automations, 'create').mockRejectedValueOnce(
      new Error('schedule failed')
    )
    vi.spyOn(destination.bots, 'delete').mockRejectedValueOnce(new Error('cleanup interrupted'))
    await expect(destination.call('bots.offer.create', submit)).rejects.toThrow(
      'cleanup interrupted'
    )
    expect(destination.store.getBotsIncludingPending()).toHaveLength(1)
    await destination.store.freezeWritesAsync()
    const restarted = host('destination')
    expect(await restarted.call('bots.offer.create', submit)).toEqual({
      reservation,
      result: { state: 'abandoned' }
    })
    expect(restarted.store.getBotsIncludingPending()).toEqual([])
    expect(restarted.store.getFolderWorkspaces()).toEqual([])
    expect(sendToChat).not.toHaveBeenCalled()
  })

  it('recovers a durable allocation interrupted immediately after creating its directory', async () => {
    const { destination, reserve } = await pairedHosts({
      ...localBotHomeFilesystem,
      reserveDirectory: async (path) => {
        await localBotHomeFilesystem.reserveDirectory(path)
        throw new Error('allocation interrupted')
      }
    })
    const reservation = await reserve()
    const submit = { reservation, create }
    await expect(destination.call('bots.offer.create', submit)).rejects.toThrow(
      'allocation interrupted'
    )
    expect(readdirSync(destination.home)).toHaveLength(1)
    await destination.store.freezeWritesAsync()
    const restarted = host('destination')
    expect(await restarted.call('bots.offer.create', submit)).toEqual({
      reservation,
      result: { state: 'abandoned' }
    })
    expect(readdirSync(restarted.home)).toEqual([])
    expect(restarted.store.getBotsIncludingPending()).toEqual([])
  })

  it('publishes the durable reservation and lets a client recover a lost reserve reply and retry', async ({
    onTestFinished
  }) => {
    const { source, destination, reserve } = await pairedHosts()
    const markers: (string | undefined)[] = []
    const stop = source.runtime.parts.events.clientEvents.on((event) => {
      if (event.type === 'botsChanged' && event.botIds?.includes(offer.botId)) {
        const saved = readPersistedState(join(dirname(source.home), 'orca-data.json'))
        const proposer = saved.bots?.find(({ id }) => id === offer.botId)
        markers.push(
          proposer?.acceptedOffers?.find(({ offerId }) => offerId === offer.offerId)?.botId
        )
      }
    })
    onTestFinished(stop)
    await reserve() // The first reply never reaches the client.
    await vi.waitFor(() => expect(markers[0]).toBeDefined())
    const { reservation } = z
      .object({ reservation: BotRemoteOfferReservation })
      .parse(await source.call('bots.offer.reservation', offer))
    expect(markers).toEqual([reservation.attemptId])
    const abandoned = await destination.call('bots.offer.abandon', reservation)
    expect(await source.call('bots.offer.settle', abandoned)).toBeNull()
    await vi.waitFor(() => expect(markers).toEqual([reservation.attemptId, undefined]))
    const next = await reserve()
    expect(next.attemptId).not.toBe(reservation.attemptId)
    await expect(source.call('bots.offer.settle', abandoned)).rejects.toThrow('current reservation')
    expect(await destination.call('bots.offer.create', { reservation, create })).toEqual(abandoned)
    expect(
      await destination.call('bots.offer.create', { reservation: next, create })
    ).toMatchObject({
      result: { state: 'created' }
    })
    expect(destination.bots.list()).toHaveLength(1)
  })

  it('refuses a wrong installation, changed parameters, and callers without owner authority', async () => {
    const { source, destination, reserve } = await pairedHosts()
    const reservation = await reserve()
    const submit = { reservation, create }
    await expect(source.call('bots.offer.create', submit)).rejects.toThrow(
      'different Orca installation'
    )
    await expect(
      destination.call('bots.offer.create', { reservation, create: { ...create, name: 'Edited' } })
    ).rejects.toThrow('do not match')
    for (const caller of [
      { caller: LOCAL_CLI_RPC_CALLER },
      { caller: { kind: 'paired-device', deviceId: 'agent', agent: true } } as const,
      { clientKind: 'runtime' } as const
    ]) {
      const denied = {
        ok: false,
        error: { code: 'invalid_argument', message: expect.stringContaining('Only your owner') }
      }
      expect(await destination.rpc('bots.offer.create', submit, caller)).toMatchObject(denied)
      expect(await destination.rpc('bots.offer.lookup', reservation, caller)).toMatchObject(denied)
      expect(await destination.rpc('bots.offer.abandon', reservation, caller)).toMatchObject(denied)
      expect(await source.rpc('bots.offer.reservation', offer, caller)).toMatchObject(denied)
      expect(
        await source.rpc(
          'bots.offer.reserve',
          { offer, destinationInstallationId: DESTINATION_ID, create },
          caller
        )
      ).toMatchObject(denied)
      expect(
        await source.rpc(
          'bots.offer.settle',
          {
            reservation,
            result: { state: 'abandoned' }
          },
          caller
        )
      ).toMatchObject(denied)
    }
    expect(await destination.call('bots.offer.lookup', reservation)).toBeNull()
    expect(destination.bots.list()).toEqual([])
    expect(await source.call('bots.offer.reservation', offer)).toEqual({ reservation })
  })

  it('skips the initial Home Chat greeting turn when noGreeting is set on local create or remote offer', async () => {
    const { source, destination } = await pairedHosts()

    // Default local create still sends the initial greeting turn.
    await source.call('bots.create', { name: 'Greeter', agent: 'codex' })
    await vi.waitFor(() => expect(sendToChat).toHaveBeenCalledTimes(1))

    // Local create with noGreeting skips the initial greeting turn completely.
    sendToChat.mockClear()
    const createdQuiet = z
      .object({ bot: z.object({ id: z.string(), name: z.string() }) })
      .parse(
        await source.call('bots.create', { name: 'Quiet Local', agent: 'codex', noGreeting: true })
      )
    expect(createdQuiet.bot.name).toBe('Quiet Local')
    await Promise.resolve()
    await Promise.resolve()
    expect(sendToChat).not.toHaveBeenCalled()

    // Remote offer create with noGreeting creates the bot without sending kickoff.
    const quietCreate = { name: 'Quiet Remote', agent: 'codex', noGreeting: true } as const
    const { reservation } = z.object({ reservation: BotRemoteOfferReservation }).parse(
      await source.call('bots.offer.reserve', {
        offer: { botId: sourceBot.id, offerId: 'offer-quiet' },
        destinationInstallationId: DESTINATION_ID,
        create: quietCreate
      })
    )
    expect(
      await destination.call('bots.offer.create', { reservation, create: quietCreate })
    ).toMatchObject({ result: { state: 'created' } })
    await Promise.resolve()
    await Promise.resolve()
    expect(sendToChat).not.toHaveBeenCalled()
    expect(destination.bots.list().map((entry) => entry.name)).toEqual(['Quiet Remote'])
  })

  it('prevents older owner clients from dropping noGreeting via separate offer envelopes and host-side fromOffer enforcement', async () => {
    const baseOffer = {
      botId: sourceBot.id,
      offerId: 'offer-envelope-1',
      proposal: { name: 'QuietBot', purpose: 'Setup first', agent: 'codex' as const },
      offeredAt: 1
    }
    const legacyBody = botCreateOfferBody(baseOffer, sourceBot.name)
    expect('botCreateOfferWithAgent' in legacyBody).toBe(true)
    expect(botCreateOfferOf(legacyBody)?.proposal.noGreeting).toBeUndefined()

    const quietBody = botCreateOfferBody(
      { ...baseOffer, proposal: { ...baseOffer.proposal, noGreeting: true } },
      sourceBot.name
    )
    expect('botCreateOffer' in quietBody).toBe(false)
    expect('botCreateOfferWithAgent' in quietBody).toBe(false)
    expect(botCreateOfferOf(quietBody)?.proposal.noGreeting).toBe(true)

    // Host-side enforcement: local bots.create with fromOffer enforces saved noGreeting even if client omits it.
    const { source } = await pairedHosts()
    const appendedBodies: Parameters<typeof botCreateOfferOf>[0][] = []
    const workspaceId = folderWorkspaceKey(sourceBot.folderWorkspaceId)
    const stubHost = {
      deps: {
        store: {
          getConversation: () => ({ location: { workspaceId } })
        }
      },
      captureAgentStartDestination: async (sessionId: string) => ({
        sessionId,
        epoch: 1,
        contextId: null
      }),
      appendAgentStart: async (
        _dest: unknown,
        entry: { body: Parameters<typeof botCreateOfferOf>[0] }
      ) => {
        appendedBodies.push(entry.body)
        return true
      }
    }
    setStructuredAgentSessionHost(Object.assign(Object.create(null), stubHost))
    try {
      const callerSessionId = '11111111-1111-4111-8111-111111111111'
      source.store.saveBot({ ...sourceBot, chatSessionId: callerSessionId })
      const offered = await source.call('bots.createOffer', {
        callerSessionId,
        name: 'Quiet Offered',
        purpose: 'Created without greeting',
        agent: 'codex',
        noGreeting: true
      })
      expect(offered).toMatchObject({ offered: true })
      const savedCard = botCreateOfferOf(appendedBodies[0]!)
      expect(savedCard?.proposal.noGreeting).toBe(true)

      sendToChat.mockClear()
      await source.call('bots.create', {
        name: 'Quiet Offered',
        agent: 'codex',
        fromOffer: { botId: sourceBot.id, offerId: savedCard!.offerId }
      })
      await Promise.resolve()
      await Promise.resolve()
      expect(sendToChat).not.toHaveBeenCalled()
    } finally {
      setStructuredAgentSessionHost(null)
    }

    // Remote destination offer with noGreeting uses a distinct frame kind older clients do not accept.
    expect(BOT_CREATE_OFFER_DESTINATION_NO_GREETING_FRAME_KIND).not.toBe(
      BOT_CREATE_OFFER_DESTINATION_FRAME_KIND
    )
    const remoteOfferPayload = {
      ...baseOffer,
      proposal: {
        ...baseOffer.proposal,
        noGreeting: true,
        destination: { version: 1, installationId: DESTINATION_ID, label: 'Remote' }
      }
    }
    const parsedRemoteNoGreeting = nativeChatBotCardOf({
      providerFrame: {
        provider: 'orca',
        kind: BOT_CREATE_OFFER_DESTINATION_NO_GREETING_FRAME_KIND,
        payload: boundPayload(JSON.stringify(remoteOfferPayload), PROVIDER_FRAME_PAYLOAD_LIMITS)
      }
    })
    expect(parsedRemoteNoGreeting?.kind).toBe('createOffer')
    if (parsedRemoteNoGreeting?.kind === 'createOffer') {
      expect(parsedRemoteNoGreeting.value.proposal.noGreeting).toBe(true)
    }
    expect(
      nativeChatBotCardOf({
        providerFrame: {
          provider: 'orca',
          kind: BOT_CREATE_OFFER_DESTINATION_FRAME_KIND,
          payload: boundPayload(
            JSON.stringify({
              ...baseOffer,
              proposal: {
                ...baseOffer.proposal,
                destination: { version: 1, installationId: DESTINATION_ID, label: 'Remote' }
              }
            }),
            PROVIDER_FRAME_PAYLOAD_LIMITS
          )
        }
      })?.kind
    ).toBe('createOffer')
  })
})
