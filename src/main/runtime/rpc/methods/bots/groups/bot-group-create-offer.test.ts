import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalPlainStatusItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import {
  formatOrcaSessionAddress,
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { botGroupOfferOf } from '#shared/bots/groups/bot-group-offer'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { createBotGroupOnce } from '../../../../../bots/groups/bot-group-from-offer'
import { deleteBotGroup } from '../../../../../bots/groups/bot-group-membership'
import { runtimeBotGroups } from '../../../../../bots/groups/bot-group-runtime'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import Database from '../../../../../sqlite/sync-database'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  BOT_GROUP_OFFER_GENERATIONS_LIMIT,
  BotGroupOfferStore,
  ensureBotGroupOffersTable
} from '../../../../orchestration/db/bot-groups/bot-group-offers-db'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../callers/rpc-caller-identity'
import { needsOrchestrationCallerResolution } from '../../../orchestration/callers/orchestration-session-caller'
import { InvalidArgumentError, type RpcContext } from '../../../core'
import { BOT_GROUP_CREATE_OFFER_METHOD } from './bot-group-create-offer'
import { BOT_GROUP_METHODS } from './bot-groups'

const CHAT_0_ID = parseOrcaSessionAddress('orca_session_id:00000000-0000-4000-8000-000000000000')!
const OTHER_SESSION_ID = parseOrcaSessionAddress(
  'orca_session_id:11111111-1111-4111-8111-111111111111'
)!
const WORKER_SESSION_ID = parseOrcaSessionAddress(
  'orca_session_id:22222222-2222-4222-8222-222222222222'
)!
const LOOK_SESSION_ID = parseOrcaSessionAddress(
  'orca_session_id:33333333-3333-4333-8333-333333333333'
)!
const PLAIN_CHAT_ID = parseOrcaSessionAddress(
  'orca_session_id:44444444-4444-4444-8444-444444444444'
)!
const UNKNOWN_SESSION_ID = parseOrcaSessionAddress(
  'orca_session_id:55555555-5555-4555-8555-555555555555'
)!

const { startBotSession, closeMemberChat, removeBotGroupHome, isBotOwnChat, sessionRecords } =
  vi.hoisted(() => ({
    startBotSession: vi.fn(
      async (_runtime: unknown, _bot: unknown, options: { sessionId: string }) => options.sessionId
    ),
    closeMemberChat: vi.fn(async () => {}),
    removeBotGroupHome: vi.fn(async () => {}),
    isBotOwnChat: vi.fn(
      (record: { sessionId: string }) => record.sessionId !== '22222222-2222-4222-8222-222222222222'
    ),
    sessionRecords: new Map<string, { sessionId: string }>()
  }))

vi.mock('../../../../../bots/chats/bot-chat-session', () => ({
  startBotSession,
  requireStructuredHost: async () => ({ deps: { store: { getRecord: () => null } } })
}))
vi.mock('../../../../../bots/chats/bot-mail-chat', () => ({
  closeMemberChat
}))
vi.mock('../../../../../bots/workspaces/bot-home-workspace', () => ({
  removeBotGroupHome
}))
vi.mock('../../../../../bots/chats/bot-own-chat', () => ({
  isBotOwnChat
}))
vi.mock('../../../../orchestration/addressing/session-lineage/structured-session-lineage', () => ({
  readAgentSessionRecordStore: () => ({
    getRecord: (sessionId: string) => sessionRecords.get(sessionId) ?? null
  })
}))

const databases: OrchestrationDb[] = []

afterEach(() => {
  setStructuredAgentSessionHost(null)
  sessionRecords.clear()
  for (const db of databases.splice(0)) {
    db.close()
  }
  startBotSession.mockClear()
  closeMemberChat.mockClear()
  removeBotGroupHome.mockClear()
  isBotOwnChat.mockClear()
})

function makeBots(count: number) {
  return Array.from({ length: count }, (_, index) =>
    makeTestBot({
      id: `bot-${index}`,
      name: `Bot ${index}`,
      folder: `bot-${index}`,
      folderWorkspaceId: `home-${index}`
    })
  )
}

function makeOrchestrationCaller(sessionId: OrcaSessionId) {
  return {
    sessionId,
    orcaSessionId: sessionId,
    workspaceId: 'folder:home-0',
    address: formatOrcaSessionAddress(sessionId),
    terminalHandle: null,
    paneKey: null
  }
}

function makeRuntime(options?: {
  lookAroundSessionId?: string
  bots?: ReturnType<typeof makeBots>
  onGroupsChanged?: () => void
}) {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const bots = options?.bots ?? makeBots(33)
  let homeCount = 0
  const runtimeStub = {
    parts: {
      bots: {
        notifyBotGroupsChanged: () => {
          options?.onGroupsChanged?.()
        },
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => bots,
          createGroupHome: async (name: string) => {
            homeCount += 1
            return {
              folder: `${name.toLowerCase()}-${homeCount}`,
              folderWorkspaceId: `group-home-${homeCount}`
            }
          }
        },
        lookAround: {
          botOfLook: (sessionId: string) =>
            sessionId === options?.lookAroundSessionId ? bots[0] : null,
          botOfTidyUp: () => null
        }
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db
      },
      host: {
        readMachineName: () => 'test-host'
      },
      window: { windowOwnership: { isFrozenForQuit: () => false } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply only the runtime ports touched by group offers and creation.
  const runtime = runtimeStub as unknown as RpcContext['runtime']
  return { db, bots, runtime, groups: runtimeBotGroups(runtime) }
}

function makeOfferHarness(options?: {
  lookAroundSessionId?: string
  appendResult?: boolean
  appendError?: Error
  commitBeforeThrow?: boolean
  onAppend?: (offerId: string) => void
}) {
  const { db, bots, runtime, groups } = makeRuntime(options)
  const written: AgentJournalPlainStatusItem[] = []
  const committedMessageIds = new Set<string>()
  const sessions = new Map<string, string>([
    [CHAT_0_ID, 'folder:home-0'],
    [WORKER_SESSION_ID, 'folder:home-0'],
    ['bot-group-member-seat-0', 'folder:home-0'],
    [LOOK_SESSION_ID, 'folder:home-0'],
    [PLAIN_CHAT_ID, 'worktree:repo-1']
  ])
  for (const sessionId of sessions.keys()) {
    sessionRecords.set(sessionId, { sessionId })
  }
  const host = {
    deps: {
      store: {
        getConversation: (sessionId: string) => {
          const workspaceId = sessions.get(sessionId)
          return workspaceId ? { location: { workspaceId } } : undefined
        }
      }
    },
    captureAgentStartDestination: async (sessionId: string) =>
      sessions.has(sessionId) ? { sessionId, epoch: '1', contextId: null } : null,
    appendAgentStart: async (
      _destination: unknown,
      { body, messageId }: { body: AgentJournalPlainStatusItem; messageId: string }
    ) => {
      const offerId = messageId.replace(/^bot-group-offer:/, '')
      options?.onAppend?.(offerId)
      if (options?.appendError) {
        if (options.commitBeforeThrow) {
          committedMessageIds.add(messageId)
          written.push(body)
        }
        throw options.appendError
      }
      if (options?.appendResult === false) {
        return false
      }
      committedMessageIds.add(messageId)
      written.push(body)
      return true
    },
    hasAgentStartMessage: async (_sessionId: string, messageId: string) =>
      committedMessageIds.has(messageId)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createOffer only reads conversation location and appends a status item.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  return { db, bots, runtime, groups, written }
}

function seedSavedOffer(
  groups: ReturnType<typeof runtimeBotGroups>,
  override?: Partial<{
    offerId: string
    botId: string
    name: string
    botIds: string[]
    published: boolean
    sessionId: string
  }>
) {
  const offerId = override?.offerId ?? 'offer-123'
  const botId = override?.botId ?? 'bot-0'
  const name = override?.name ?? 'Launch crew'
  const botIds = override?.botIds ?? ['bot-0', 'bot-1']
  groups.store.saveOffer(
    {
      offerId,
      botId,
      name,
      members: botIds.map((id) => ({ botId: id, name: id })),
      offeredAt: 1_700_000_000_000
    },
    override?.sessionId ?? CHAT_0_ID
  )
  if (override?.published !== false) {
    groups.store.markOfferPublished(offerId)
  }
  return { offerId, botId, name, botIds }
}

describe('bots.groups.createOffer', () => {
  it('triggers server caller resolution when session evidence is present on dispatch', () => {
    expect(
      needsOrchestrationCallerResolution(
        {
          id: 'req-1',
          authToken: '',
          method: 'bots.groups.createOffer',
          params: { callerSessionId: CHAT_0_ID, name: 'Team', botIds: ['bot-1'] },
          orchestrationCompatibilityEvidence: { agentSessionId: CHAT_0_ID }
        },
        undefined
      )
    ).toBe(true)
    expect(
      needsOrchestrationCallerResolution(
        {
          id: 'req-2',
          authToken: '',
          method: 'bots.groups.createOffer',
          params: { callerSessionId: CHAT_0_ID, name: 'Team', botIds: ['bot-1'] }
        },
        undefined
      )
    ).toBe(false)
  })

  it('enforces the 32-member cap including caller, non-empty --bot, and bot validation before writing', async () => {
    const { bots, runtime, groups, written } = makeOfferHarness()
    const call = (botIds: string[], withoutCaller?: true) =>
      BOT_GROUP_CREATE_OFFER_METHOD.handler(
        BOT_GROUP_CREATE_OFFER_METHOD.params.parse({
          callerSessionId: CHAT_0_ID,
          name: 'Team',
          botIds,
          withoutCaller
        }),
        { runtime, orchestrationCaller: makeOrchestrationCaller(CHAT_0_ID) }
      )
    const others = bots.slice(1).map((bot) => bot.id)

    expect(() =>
      BOT_GROUP_CREATE_OFFER_METHOD.params.parse({
        callerSessionId: CHAT_0_ID,
        name: 'Team',
        botIds: []
      })
    ).toThrow()
    await expect(call(others)).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(call(['bot-0'], true)).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(call(['bot-0', 'bot-0', 'bot-1'])).rejects.toThrow(
      'Each bot can only be listed once in a group offer.'
    )
    await expect(call(['bot-unknown'])).rejects.toBeInstanceOf(BotFailureError)
    await expect(call(['bot-1', 'bot-1'])).rejects.toThrow(
      'Each bot can only be listed once in a group offer.'
    )
    expect(written).toEqual([])

    // Single explicit caller selector remains valid.
    await call(['bot-0', 'bot-1'])
    expect(botGroupOfferOf(written[0])?.members.map((member) => member.botId)).toEqual([
      'bot-0',
      'bot-1'
    ])
    written.length = 0

    await call(others.slice(0, 31))
    const withCaller = botGroupOfferOf(written[0])
    expect(withCaller?.members).toHaveLength(32)
    expect(withCaller?.members[0]).toEqual({ botId: 'bot-0', name: 'Bot 0' })
    expect(withCaller?.members[31]).toEqual({ botId: 'bot-31', name: 'Bot 31' })
    expect(groups.store.getOffer(withCaller!.offerId)?.offer.members).toHaveLength(32)

    await call(others, true)
    const withoutCallerOffer = botGroupOfferOf(written[1])
    expect(withoutCallerOffer?.members).toHaveLength(32)
    expect(withoutCallerOffer?.members[0]).toEqual({ botId: 'bot-1', name: 'Bot 1' })
    expect(withoutCallerOffer?.members[31]).toEqual({ botId: 'bot-32', name: 'Bot 32' })
    expect(groups.store.getOffer(withoutCallerOffer!.offerId)?.offer.members).toHaveLength(32)
  })

  it('persists the offer unpublished before append, cleans up on definite refusal, and keeps indeterminate throws verifiable via journal', async () => {
    let seenPublishedDuringAppend: boolean | undefined
    const okHarness = makeOfferHarness({
      onAppend: (offerId) => {
        seenPublishedDuringAppend = okHarness.groups.store.getOffer(offerId)?.published
      }
    })
    await BOT_GROUP_CREATE_OFFER_METHOD.handler(
      BOT_GROUP_CREATE_OFFER_METHOD.params.parse({
        callerSessionId: CHAT_0_ID,
        name: 'Durable crew',
        botIds: ['bot-1']
      }),
      { runtime: okHarness.runtime, orchestrationCaller: makeOrchestrationCaller(CHAT_0_ID) }
    )
    expect(seenPublishedDuringAppend).toBe(false)
    const okOffer = botGroupOfferOf(okHarness.written[0])!
    expect(okHarness.groups.store.getOffer(okOffer.offerId)?.published).toBe(true)

    let refusedOfferId = ''
    const refusedHarness = makeOfferHarness({
      appendResult: false,
      onAppend: (offerId) => {
        refusedOfferId = offerId
        expect(refusedHarness.groups.store.getOffer(offerId)?.published).toBe(false)
      }
    })
    await expect(
      BOT_GROUP_CREATE_OFFER_METHOD.handler(
        BOT_GROUP_CREATE_OFFER_METHOD.params.parse({
          callerSessionId: CHAT_0_ID,
          name: 'Refused crew',
          botIds: ['bot-1']
        }),
        {
          runtime: refusedHarness.runtime,
          orchestrationCaller: makeOrchestrationCaller(CHAT_0_ID)
        }
      )
    ).rejects.toBeInstanceOf(InvalidArgumentError)
    expect(refusedOfferId).not.toBe('')
    expect(refusedHarness.groups.store.getOffer(refusedOfferId)).toBeNull()

    // Saved-but-unpublished offer with no card in the journal cannot be accepted.
    const unpublished = seedSavedOffer(okHarness.groups, {
      offerId: 'offer-never-appended',
      published: false
    })
    await expect(
      createBotGroupOnce(okHarness.groups, {
        name: unpublished.name,
        botIds: unpublished.botIds,
        fromOffer: { botId: unpublished.botId, offerId: unpublished.offerId, generation: 1 }
      })
    ).rejects.toBeInstanceOf(InvalidArgumentError)

    // Indeterminate throw where the journal DID commit the card keeps the offer and remains acceptable.
    let thrownOfferId = ''
    const thrownHarness = makeOfferHarness({
      appendError: new Error('journal ack lost'),
      commitBeforeThrow: true,
      onAppend: (offerId) => {
        thrownOfferId = offerId
      }
    })
    await expect(
      BOT_GROUP_CREATE_OFFER_METHOD.handler(
        BOT_GROUP_CREATE_OFFER_METHOD.params.parse({
          callerSessionId: CHAT_0_ID,
          name: 'Indeterminate crew',
          botIds: ['bot-1']
        }),
        {
          runtime: thrownHarness.runtime,
          orchestrationCaller: makeOrchestrationCaller(CHAT_0_ID)
        }
      )
    ).rejects.toThrow('journal ack lost')
    expect(thrownOfferId).not.toBe('')
    expect(thrownHarness.groups.store.getOffer(thrownOfferId)?.published).toBe(false)
    const recovered = await createBotGroupOnce(thrownHarness.groups, {
      name: 'Indeterminate crew',
      botIds: ['bot-0', 'bot-1'],
      fromOffer: { botId: 'bot-0', offerId: thrownOfferId, generation: 1 }
    })
    expect(recovered.group.fromOfferId).toBe(thrownOfferId)
    expect(thrownHarness.groups.store.getOffer(thrownOfferId)?.published).toBe(true)
  })

  it('refuses missing or mismatched caller identity, non-bot chats, workers in Home, paired devices, look-around runs, and group-room seats', async () => {
    const { runtime, written } = makeOfferHarness({ lookAroundSessionId: LOOK_SESSION_ID })
    const call = (
      callerSessionId: string,
      opts?: { pairedDeviceId?: string; orchestrationCallerSessionId?: OrcaSessionId }
    ) =>
      BOT_GROUP_CREATE_OFFER_METHOD.handler(
        BOT_GROUP_CREATE_OFFER_METHOD.params.parse({
          callerSessionId,
          name: 'Crew',
          botIds: ['bot-1']
        }),
        {
          runtime,
          pairedDeviceId: opts?.pairedDeviceId,
          ...(opts?.orchestrationCallerSessionId
            ? { orchestrationCaller: makeOrchestrationCaller(opts.orchestrationCallerSessionId) }
            : {})
        }
      )

    await expect(call(CHAT_0_ID)).rejects.toThrow("Run this from a bot's own chat.")
    await expect(
      call(CHAT_0_ID, { orchestrationCallerSessionId: OTHER_SESSION_ID })
    ).rejects.toThrow("Run this from a bot's own chat.")
    await expect(
      call(CHAT_0_ID, { pairedDeviceId: 'phone-1', orchestrationCallerSessionId: CHAT_0_ID })
    ).rejects.toThrow("Run this from a bot's own chat.")
    await expect(
      call(PLAIN_CHAT_ID, { orchestrationCallerSessionId: PLAIN_CHAT_ID })
    ).rejects.toThrow("Run this from a bot's chat.")
    await expect(
      call(WORKER_SESSION_ID, { orchestrationCallerSessionId: WORKER_SESSION_ID })
    ).rejects.toThrow("Run this from a bot's own chat.")
    await expect(
      call(UNKNOWN_SESSION_ID, { orchestrationCallerSessionId: UNKNOWN_SESSION_ID })
    ).rejects.toThrow("Run this from a bot's chat.")
    await expect(
      call(LOOK_SESSION_ID, { orchestrationCallerSessionId: LOOK_SESSION_ID })
    ).rejects.toThrow('Looking around can only read. Suggest this as a next step instead.')
    const seatCallerStub = {
      sessionId: 'bot-group-member-seat-0',
      orcaSessionId: 'bot-group-member-seat-0',
      workspaceId: 'folder:home-0',
      address: formatOrcaSessionAddress(CHAT_0_ID),
      terminalHandle: null,
      paneKey: null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests group-room refusal after identity check with a non-UUID seat id.
    const seatCaller = seatCallerStub as unknown as RpcContext['orchestrationCaller']
    await expect(
      BOT_GROUP_CREATE_OFFER_METHOD.handler(
        BOT_GROUP_CREATE_OFFER_METHOD.params.parse({
          callerSessionId: 'bot-group-member-seat-0',
          name: 'Crew',
          botIds: ['bot-1']
        }),
        { runtime, orchestrationCaller: seatCaller }
      )
    ).rejects.toThrow(/group/i)
    expect(written).toEqual([])
  })
})

describe('bots.groups.create offer authorization', () => {
  const createMethod = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.create')!

  it('restricts fromOffer acceptance to desktop owner calls without tightening direct create', async () => {
    const { runtime, groups } = makeRuntime({ bots: makeBots(3) })
    const saved = seedSavedOffer(groups)
    const offerInput = {
      name: saved.name,
      botIds: saved.botIds,
      fromOffer: { botId: saved.botId, offerId: saved.offerId, generation: 1 }
    }
    const callCreate = (
      params: Record<string, unknown>,
      caller: RpcCallerIdentity,
      extra?: Partial<RpcContext>
    ) => createMethod.handler(createMethod.params.parse(params), { runtime, caller, ...extra })

    // Paired phone, paired CLI (agent:true), local CLI, and plugin are all denied on fromOffer.
    await expect(
      callCreate(offerInput, { kind: 'paired-device', deviceId: 'phone-1' })
    ).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(
      callCreate(offerInput, { kind: 'paired-device', deviceId: 'cli-1', agent: true })
    ).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(callCreate(offerInput, LOCAL_CLI_RPC_CALLER)).rejects.toThrow()
    await expect(
      callCreate(offerInput, DESKTOP_RPC_CALLER, {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only plugin presence is checked.
        plugin: {} as RpcContext['plugin']
      })
    ).rejects.toBeInstanceOf(InvalidArgumentError)
    expect(groups.store.list()).toHaveLength(0)

    // Pre-existing direct-create permission for paired devices stays intact.
    const direct = await callCreate(
      { name: 'Direct crew', botIds: ['bot-0', 'bot-1'] },
      { kind: 'paired-device', deviceId: 'phone-1' }
    )
    expect(direct.group.name).toBe('Direct crew')

    // Desktop human owner can accept the saved offer.
    const accepted = await callCreate(offerInput, DESKTOP_RPC_CALLER)
    expect(accepted.group.fromOfferId).toBe(saved.offerId)
  })
})

describe('createBotGroupOnce', () => {
  it('binds acceptance to the saved offer, validates before dedup, dedups active presses, and blocks stale generations across delete cycles', async () => {
    const { groups } = makeRuntime({ bots: makeBots(3) })
    const saved = seedSavedOffer(groups)

    // Unstored / fabricated offer and tampered fields are refused.
    await expect(
      createBotGroupOnce(groups, {
        name: saved.name,
        botIds: saved.botIds,
        fromOffer: { botId: saved.botId, offerId: 'offer-missing', generation: 1 }
      })
    ).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(
      createBotGroupOnce(groups, {
        name: 'Tampered',
        botIds: saved.botIds,
        fromOffer: { botId: saved.botId, offerId: saved.offerId, generation: 1 }
      })
    ).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(
      createBotGroupOnce(groups, {
        name: saved.name,
        botIds: ['bot-0', 'bot-2'],
        fromOffer: { botId: saved.botId, offerId: saved.offerId, generation: 1 }
      })
    ).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(
      createBotGroupOnce(groups, {
        name: saved.name,
        botIds: saved.botIds,
        fromOffer: { botId: 'bot-2', offerId: saved.offerId, generation: 1 }
      })
    ).rejects.toBeInstanceOf(InvalidArgumentError)

    const gen1 = {
      name: saved.name,
      botIds: saved.botIds,
      fromOffer: { botId: saved.botId, offerId: saved.offerId, generation: 1 }
    }
    const [first, second] = await Promise.all([
      createBotGroupOnce(groups, gen1),
      createBotGroupOnce(groups, gen1)
    ])

    expect(first.existing).toBe(false)
    expect(second.existing).toBe(true)
    expect(second.group.id).toBe(first.group.id)
    expect(first.group.fromOfferId).toBe(saved.offerId)
    expect(first.group.replyMode).toEqual({ kind: 'bot', botId: 'bot-0' })
    expect(groups.store.list()).toHaveLength(1)
    expect(startBotSession).toHaveBeenCalledTimes(2)

    // Tampered name or roster is refused even when a live group already exists for the offer.
    await expect(
      createBotGroupOnce(groups, { ...gen1, name: 'Tampered while live' })
    ).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(
      createBotGroupOnce(groups, { ...gen1, botIds: ['bot-0', 'bot-2'] })
    ).rejects.toBeInstanceOf(InvalidArgumentError)

    // Deleting G1 advances generation to 2; delayed press rendered for generation 1 is refused.
    await deleteBotGroup(groups, first.group.id)
    expect(groups.store.list()).toHaveLength(0)
    expect(groups.store.offerGenerations()).toEqual({
      generations: { [saved.offerId]: 2 },
      truncated: false
    })
    await expect(createBotGroupOnce(groups, gen1)).rejects.toBeInstanceOf(InvalidArgumentError)
    expect(groups.store.list()).toHaveLength(0)

    // Fresh click on the reopened card (generation 2) succeeds and creates G2.
    const gen2 = {
      ...gen1,
      fromOffer: { ...gen1.fromOffer, generation: 2 }
    }
    const recreated = await createBotGroupOnce(groups, gen2)
    expect(recreated.existing).toBe(false)
    expect(recreated.group.id).not.toBe(first.group.id)
    expect(recreated.group.fromOfferId).toBe(saved.offerId)
    expect(groups.store.list()).toHaveLength(1)

    // Deleting G2 advances generation to 3; replays of both generation 1 and generation 2 are refused.
    await deleteBotGroup(groups, recreated.group.id)
    expect(groups.store.offerGenerations()).toEqual({
      generations: { [saved.offerId]: 3 },
      truncated: false
    })
    await expect(createBotGroupOnce(groups, gen1)).rejects.toBeInstanceOf(InvalidArgumentError)
    await expect(createBotGroupOnce(groups, gen2)).rejects.toBeInstanceOf(InvalidArgumentError)
    expect(groups.store.list()).toHaveLength(0)

    const third = await createBotGroupOnce(groups, {
      ...gen1,
      fromOffer: { ...gen1.fromOffer, generation: 3 }
    })
    expect(third.existing).toBe(false)
    expect(third.group.id).not.toBe(recreated.group.id)
  })

  it('returns reopened offerGenerations from bots.groups.list even after the last group is deleted, bounded to the limit', async () => {
    const listMethod = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.list')!
    const { runtime, groups } = makeRuntime({ bots: makeBots(3) })
    const saved = seedSavedOffer(groups)

    const initialList = await listMethod.handler(undefined, { runtime })
    expect(initialList.groups).toEqual([])
    expect(initialList.offerGenerations).toBeUndefined()

    const first = await createBotGroupOnce(groups, {
      name: saved.name,
      botIds: saved.botIds,
      fromOffer: { botId: saved.botId, offerId: saved.offerId, generation: 1 }
    })
    await deleteBotGroup(groups, first.group.id)
    expect(groups.store.list()).toHaveLength(0)

    const afterDelete = await listMethod.handler(undefined, { runtime })
    expect(afterDelete.groups).toEqual([])
    expect(afterDelete.offerGenerations).toEqual({ [saved.offerId]: 2 })

    const reopened = await createBotGroupOnce(groups, {
      name: saved.name,
      botIds: saved.botIds,
      fromOffer: {
        botId: saved.botId,
        offerId: saved.offerId,
        generation: afterDelete.offerGenerations![saved.offerId]
      }
    })
    expect(reopened.group.id).not.toBe(first.group.id)

    // Live accepted offers are excluded from offerGenerations, reopened rows are capped,
    // and omitted offers remain resolvable through bots.groups.offerGeneration.
    const offerGenerationMethod = BOT_GROUP_METHODS.find(
      (method) => method.name === 'bots.groups.offerGeneration'
    )!
    for (let index = 0; index < BOT_GROUP_OFFER_GENERATIONS_LIMIT + 5; index += 1) {
      const id = `offer-bulk-${String(index).padStart(3, '0')}`
      seedSavedOffer(groups, { offerId: id })
      groups.store.recordOfferAccepted(id, `group-bulk-${index}`)
      groups.store.reopenOfferForGroup(`group-bulk-${index}`)
    }
    const bounded = await listMethod.handler(undefined, { runtime })
    expect(Object.keys(bounded.offerGenerations ?? {})).toHaveLength(
      BOT_GROUP_OFFER_GENERATIONS_LIMIT
    )
    expect(bounded.offerGenerationsTruncated).toBe(true)
    expect(bounded.offerGenerations?.['offer-bulk-000']).toBeUndefined()

    const resolvedOldest = await offerGenerationMethod.handler(
      offerGenerationMethod.params.parse({ offerId: 'offer-bulk-000' }),
      { runtime }
    )
    expect(resolvedOldest.generation).toBe(2)
    const oldestAccepted = await createBotGroupOnce(groups, {
      name: saved.name,
      botIds: saved.botIds,
      fromOffer: {
        botId: saved.botId,
        offerId: 'offer-bulk-000',
        generation: resolvedOldest.generation
      }
    })
    expect(oldestAccepted.group.fromOfferId).toBe('offer-bulk-000')
  })

  it('keeps legacy rows unpublished on migration and tolerates preview tables missing the generation column', () => {
    const rawDb = new Database(':memory:')
    try {
      // Preview schema without generation, published, or session_id.
      rawDb.exec(`CREATE TABLE bot_group_offers (
        offer_id TEXT PRIMARY KEY,
        bot_id TEXT NOT NULL,
        record TEXT NOT NULL,
        accepted_group_id TEXT
      );`)
      rawDb.prepare('INSERT INTO bot_group_offers(offer_id, bot_id, record) VALUES (?, ?, ?)').run(
        'offer-preview',
        'bot-0',
        JSON.stringify({
          offerId: 'offer-preview',
          botId: 'bot-0',
          name: 'Preview crew',
          members: [
            { botId: 'bot-0', name: 'Bot 0' },
            { botId: 'bot-1', name: 'Bot 1' }
          ],
          offeredAt: 1_700_000_000_000
        })
      )
      const offers = new BotGroupOfferStore(rawDb)

      // Before migration, listing generations must not throw when generation column is absent.
      expect(offers.listBotGroupOfferGenerations()).toEqual({
        generations: {},
        truncated: false
      })
      expect(offers.getBotGroupOfferGeneration('offer-preview')).toBeNull()

      // After migration, legacy rows stay unpublished so acceptance requires journal evidence.
      ensureBotGroupOffersTable(rawDb)
      expect(offers.getBotGroupOffer('offer-preview')?.published).toBe(false)
    } finally {
      rawDb.close()
    }
  })

  it('notifies group listeners when reopening an offer whose group row vanished outside deleteBotGroup', async () => {
    const onGroupsChanged = vi.fn()
    const { groups } = makeRuntime({ bots: makeBots(3), onGroupsChanged })
    const saved = seedSavedOffer(groups)
    const first = await createBotGroupOnce(groups, {
      name: saved.name,
      botIds: saved.botIds,
      fromOffer: { botId: saved.botId, offerId: saved.offerId, generation: 1 }
    })
    onGroupsChanged.mockClear()

    // Remove the group row directly without calling deleteBotGroup.
    groups.store.deleteGroup(first.group.id)
    await expect(
      createBotGroupOnce(groups, {
        name: saved.name,
        botIds: saved.botIds,
        fromOffer: { botId: saved.botId, offerId: saved.offerId, generation: 1 }
      })
    ).rejects.toThrow('already created and deleted')
    expect(onGroupsChanged).toHaveBeenCalledTimes(1)
    expect(groups.store.getOffer(saved.offerId)?.generation).toBe(2)
  })

  it('refuses a fromOffer whose proposing bot is missing on this host', async () => {
    const { groups } = makeRuntime({ bots: makeBots(3) })
    const saved = seedSavedOffer(groups, {
      offerId: 'offer-999',
      botId: 'bot-missing',
      botIds: ['bot-0', 'bot-1']
    })
    await expect(
      createBotGroupOnce(groups, {
        name: saved.name,
        botIds: saved.botIds,
        fromOffer: { botId: saved.botId, offerId: saved.offerId, generation: 1 }
      })
    ).rejects.toBeInstanceOf(InvalidArgumentError)
    expect(groups.store.list()).toHaveLength(0)
    expect(startBotSession).not.toHaveBeenCalled()
  })
})
