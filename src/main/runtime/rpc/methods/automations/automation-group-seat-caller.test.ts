import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutomationEventTrigger } from '../../../../../shared/automation-event-triggers'
import type {
  Automation,
  AutomationBotTarget,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import type {
  AutomationOwnerPrecondition,
  AutomationUpdatePreconditions
} from '../../../../../shared/automations/ownership/automation-owner-precondition'
import { message } from '../orchestration/messaging/bot-recipient.test-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import { runtimeBotGroups } from '../../../../bots/groups/bot-group-runtime'
import type { AutomationWebhooks } from '../../../../webhooks/webhook-host-service'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import { RuntimeAutomationController } from '../../../integrations/automations/runtime-automation-controller'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { RpcDispatcher } from '../../dispatcher'
import { AUTOMATION_METHODS } from './automations'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { withInMemorySessions } from '../../../construction/test-context/in-memory-session-store-fixture'
import { noClientBrowserPages } from '../../testing/no-client-browser-pages.test-fixtures'

const NOW = Date.parse('2030-01-01T12:00:00.000Z')
const BOT_A_HOME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const BOT_B_HOME = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const BOT_B_SIDE_THREAD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const WORKER_SESSION = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const SEAT_A = 'bot-group-member-seat-a'
const SEAT_B = 'bot-group-member-seat-b'

const BOT_A: Pick<Bot, 'id' | 'name' | 'agent' | 'folderWorkspaceId' | 'chatSessionId'> = {
  id: 'bot-a',
  name: 'alpha',
  agent: 'claude',
  folderWorkspaceId: 'folder-a',
  chatSessionId: BOT_A_HOME
}

const BOT_B: Pick<Bot, 'id' | 'name' | 'agent' | 'folderWorkspaceId' | 'chatSessionId'> = {
  id: 'bot-b',
  name: 'beta',
  agent: 'claude',
  folderWorkspaceId: 'folder-b',
  chatSessionId: BOT_B_HOME
}

const SEAT_B_TARGET: AutomationBotTarget = {
  botId: BOT_B.id,
  runsIn: 'chat',
  chat: { sessionId: SEAT_B },
  resultsTo: 'chat'
}

const HOME_B_TARGET: AutomationBotTarget = {
  botId: BOT_B.id,
  runsIn: 'chat',
  resultsTo: 'chat'
}

function savedAutomation(id: string, bot: AutomationBotTarget): Automation {
  return {
    id,
    name: `auto-${id}`,
    prompt: 'Original prompt',
    precheck: null,
    agentId: 'claude',
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'folder:folder-b',
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: NOW,
    enabled: true,
    nextRunAt: NOW + 3_600_000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 15,
    createdAt: NOW,
    updatedAt: NOW,
    bot
  }
}

const SESSION_WORKSPACES = new Map([
  [BOT_A_HOME, folderWorkspaceKey(BOT_A.folderWorkspaceId)],
  [BOT_B_HOME, folderWorkspaceKey(BOT_B.folderWorkspaceId)],
  [BOT_B_SIDE_THREAD, folderWorkspaceKey(BOT_B.folderWorkspaceId)],
  [SEAT_B, folderWorkspaceKey(BOT_B.folderWorkspaceId)],
  [WORKER_SESSION, 'worktree:repo-1::/repos/one']
])

describe('group room seat automation caller authorization', () => {
  const openDbs: OrchestrationDb[] = []
  let team: { role: Record<string, string>; log: Record<string, object>; noSeat?: true } | undefined

  afterEach(() => {
    team = undefined
    setStructuredAgentSessionHost(null)
    for (const db of openDbs.splice(0)) {
      db.close()
    }
  })

  /** Bots A and B, each seated in one room, with their chats' workspaces readable by session id. */
  function groupRoomDispatcher(automations: Record<string, unknown>): RpcDispatcher {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const getConversation = (id: string) => {
      const workspaceId = team?.noSeat && id === SEAT_B ? undefined : SESSION_WORKSPACES.get(id)
      return workspaceId ? { sessionId: id, location: { workspaceId } } : undefined
    }
    const init = { items: [], submissions: [] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession, journalReads and the /clear root resolver read only these lookups.
    const host = {
      deps: {
        store: { getConversation, listConversations: () => [], latestClearedFrom: () => null }
      },
      journalReads: async (id: string) => ({
        operationWindow: async () => ({ complete: true, snapshot: { ...init, ...team?.log[id] } }),
        promptItem: async () => null
      })
    } as unknown as StructuredAgentSessionHost
    setStructuredAgentSessionHost(host)
    const orchestration = { getOrchestrationDb: () => db, getExistingOrchestrationDb: () => db }
    const hostPart = { getRuntimeId: () => 'test-runtime' }
    const lookAround = { botOfLook: () => null, botOfTidyUp: () => null }
    const people = Object.entries(team?.role ?? {}).map(([id, role]) => ({ accountId: id, role }))
    const shares = people.map(({ accountId }) => ({ kind: 'account', accountId, acceptedAt: 1 }))
    const bots = {
      lookAround,
      getExternalConversationSeam: () => undefined,
      records: {
        enabled: () => true,
        list: () => [BOT_A, team ? { ...BOT_B, shares } : BOT_B],
        shareRoles: {
          teamOf: (id: string) => (id === BOT_B.id && team ? { people } : undefined),
          teamRoleNow: (a: { accountId: string }) => team?.role[a.accountId]
        }
      }
    }
    const bare = { listRuns: () => [], ownerPrecondition: () => null }
    const commands = { automations: { ...bare, ...automations } }
    const chatHost = { ensureStructuredAgentSessionHost: async () => {} }
    const browser = noClientBrowserPages
    const runtimeFields = {
      parts: { bots, chatHost, host: hostPart, orchestration, browser, commands }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Exercises AUTOMATION_METHODS with a real BotGroupStore backed by OrchestrationDb.
    const runtime = runtimeFields as unknown as OrcaRuntimeService
    runtimeBotGroups(runtime).store.put({
      id: 'group-1',
      name: 'Ops Room',
      hostId: 'local',
      revision: 1,
      folder: 'group-1',
      folderWorkspaceId: 'folder-group-1',
      createdAt: NOW,
      members: [
        { botId: BOT_A.id, sessionId: SEAT_A },
        { botId: BOT_B.id, sessionId: SEAT_B }
      ],
      replyMode: { kind: 'all' }
    })
    return new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
  }

  function setup(initial: readonly Automation[] = []) {
    const saved = new Map(initial.map((entry) => [entry.id, entry]))
    const createAutomation = vi.fn(async (input: { bot?: AutomationBotTarget; name: string }) => {
      const created: Automation = {
        ...savedAutomation('created-1', input.bot ?? HOME_B_TARGET),
        name: input.name,
        bot: input.bot
      }
      saved.set(created.id, created)
      return created
    })
    const updateAutomation = vi.fn(
      async (
        id: string,
        updates: { prompt?: string; bot?: AutomationBotTarget },
        _options?: AutomationUpdatePreconditions
      ) => {
        const current = saved.get(id)
        if (!current) {
          throw new Error('Automation not found.')
        }
        const next: Automation = {
          ...current,
          ...(updates.prompt !== undefined ? { prompt: updates.prompt } : {}),
          ...(updates.bot !== undefined ? { bot: updates.bot } : {})
        }
        saved.set(id, next)
        return next
      }
    )
    const dispatcher = groupRoomDispatcher({
      show: (id: string) => {
        const found = saved.get(id)
        if (!found) {
          throw new Error('Automation not found.')
        }
        return found
      },
      create: createAutomation,
      update: updateAutomation
    })
    const create = (
      params: {
        bot?: AutomationBotTarget
        callerSessionId?: string
        runsInDefault?: true
        once?: { by: number }
      },
      options?: RpcDispatchStreamingOptions
    ) =>
      dispatcher.dispatch(
        {
          id: 'req-create',
          authToken: 'test',
          method: 'automation.create',
          params: {
            name: 'Probe',
            prompt: 'Check status',
            agentId: 'claude',
            workspaceMode: 'existing',
            rrule: 'FREQ=DAILY',
            dtstart: NOW,
            ...params
          }
        },
        options
      )
    const update = (
      params: {
        id: string
        updates: {
          prompt?: string
          rrule?: string
          bot?: AutomationBotTarget
          on?: AutomationEventTrigger[]
        }
        callerSessionId?: string
        expectedOwner?: AutomationOwnerPrecondition
      },
      options?: RpcDispatchStreamingOptions
    ) =>
      dispatcher.dispatch(
        {
          id: 'req-update',
          authToken: 'test',
          method: 'automation.update',
          params
        },
        options
      )
    return { create, update, createAutomation, updateAutomation }
  }

  const unauthorizedCallers: readonly {
    label: string
    callerSessionId?: string
    options?: RpcDispatchStreamingOptions
  }[] = [
    {
      label: "Bot A's Home chat",
      callerSessionId: BOT_A_HOME,
      options: { caller: { kind: 'local-cli' } }
    },
    {
      label: "Bot A's own room seat",
      callerSessionId: SEAT_A,
      options: { caller: { kind: 'local-cli' } }
    },
    {
      label: 'plain local terminal',
      callerSessionId: undefined,
      options: { caller: { kind: 'local-cli' } }
    },
    {
      label: 'worker session outside any bot home',
      callerSessionId: WORKER_SESSION,
      options: { caller: { kind: 'local-cli' } }
    },
    {
      label: 'paired-device agent',
      callerSessionId: SEAT_B,
      options: {
        caller: { kind: 'paired-device', deviceId: 'dev-1', agent: true },
        pairedDeviceId: 'dev-1'
      }
    },
    {
      label: 'a declared client with no transport identity',
      callerSessionId: SEAT_B,
      options: { clientKind: 'runtime' }
    }
  ]

  it.each(unauthorizedCallers)(
    'refuses automation.create targeting seat B from $label',
    async ({ callerSessionId, options }) => {
      const { create, createAutomation } = setup()
      const response = await create({ bot: SEAT_B_TARGET, callerSessionId }, options)
      expect(response).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining('human owner')
        }
      })
      expect(createAutomation).not.toHaveBeenCalled()
    }
  )

  it.each(unauthorizedCallers)(
    'refuses automation.update retargeting into seat B from $label',
    async ({ callerSessionId, options }) => {
      const { update, updateAutomation } = setup([savedAutomation('home-1', HOME_B_TARGET)])
      const response = await update(
        { id: 'home-1', updates: { bot: SEAT_B_TARGET }, callerSessionId },
        options
      )
      expect(response).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining('human owner')
        }
      })
      expect(updateAutomation).not.toHaveBeenCalled()
    }
  )

  it.each(unauthorizedCallers)(
    'refuses automation.update editing existing seat B automation from $label',
    async ({ callerSessionId, options }) => {
      const { update, updateAutomation } = setup([savedAutomation('seat-1', SEAT_B_TARGET)])
      const response = await update(
        {
          id: 'seat-1',
          updates: { prompt: 'Hijacked prompt', rrule: 'FREQ=HOURLY' },
          callerSessionId
        },
        options
      )
      expect(response).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          message: expect.stringContaining('human owner')
        }
      })
      expect(updateAutomation).not.toHaveBeenCalled()
    }
  )

  it("allows the owner, seat B itself and bot B's own chats to create and edit seat B automations", async () => {
    const { create, update } = setup([savedAutomation('seat-1', SEAT_B_TARGET)])

    const allowedCallers: readonly {
      callerSessionId?: string
      options: RpcDispatchStreamingOptions
    }[] = [
      { options: { caller: { kind: 'desktop' } } },
      {
        options: {
          caller: { kind: 'paired-device', deviceId: 'phone-1' },
          pairedDeviceId: 'phone-1'
        }
      },
      { callerSessionId: SEAT_B, options: { caller: { kind: 'local-cli' } } },
      { callerSessionId: BOT_B_HOME, options: { caller: { kind: 'local-cli' } } },
      { callerSessionId: BOT_B_SIDE_THREAD, options: { caller: { kind: 'local-cli' } } }
    ]

    for (const { callerSessionId, options } of allowedCallers) {
      expect(await create({ bot: SEAT_B_TARGET, callerSessionId }, options)).toMatchObject({
        ok: true,
        result: { automation: { bot: SEAT_B_TARGET } }
      })
      expect(
        await update(
          { id: 'seat-1', updates: { prompt: 'Updated prompt' }, callerSessionId },
          options
        )
      ).toMatchObject({
        ok: true,
        result: { automation: { prompt: 'Updated prompt' } }
      })
    }

    // Bot B creating implicitly in its own room seat via targetInCallerChat (runsInDefault / once).
    expect(
      await create(
        {
          bot: { botId: BOT_B.id, runsIn: 'chat', resultsTo: 'chat' },
          callerSessionId: SEAT_B,
          once: { by: NOW + 3_600_000 }
        },
        { caller: { kind: 'local-cli' } }
      )
    ).toMatchObject({
      ok: true,
      result: { automation: { bot: SEAT_B_TARGET } }
    })
    expect(
      await create(
        {
          bot: { botId: BOT_B.id, runsIn: 'new', resultsTo: 'chat' },
          callerSessionId: SEAT_B,
          runsInDefault: true
        },
        { caller: { kind: 'local-cli' } }
      )
    ).toMatchObject({
      ok: true,
      result: { automation: { bot: SEAT_B_TARGET } }
    })
  })

  it('rejects a stale plugin edit and abandons webhook minting when retargeted to seat B mid-flight', async () => {
    const saved = new Map<string, Automation>([
      ['home-1', savedAutomation('home-1', HOME_B_TARGET)],
      ['home-2', savedAutomation('home-2', HOME_B_TARGET)]
    ])
    const storeFields = {
      getSettings: () => ({}),
      getBots: () => [BOT_A, BOT_B],
      listAutomations: () => [...saved.values()],
      updateAutomation: (id: string, updates: AutomationUpdateInput) => {
        const current = saved.get(id)
        if (!current) {
          throw new Error('Automation not found.')
        }
        const next: Automation = {
          ...current,
          ...(updates.prompt !== undefined ? { prompt: updates.prompt } : {}),
          ...(updates.bot !== undefined ? { bot: updates.bot } : {}),
          ...(updates.on !== undefined ? { on: updates.on } : {})
        }
        saved.set(id, next)
        return next
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Exercises RuntimeAutomationController.update with an in-memory store.
    const store = withInMemorySessions(storeFields) as unknown as RuntimeStore
    const controller = new RuntimeAutomationController(store, {
      showRepo: async () => {
        throw new Error('unexpected repo lookup')
      },
      showManagedWorktree: async () => {
        throw new Error('unexpected worktree lookup')
      }
    })
    controller.botChat = async (_bot, id) => (id === SEAT_B ? { title: 'Ops Room' } : null)

    const webhookDraft: AutomationEventTrigger = {
      id: '',
      source: 'webhook',
      event: 'call',
      rev: 0
    }
    const gate: { onMintStarted?: () => void; releaseMint?: () => void } = {}
    let mintCounter = 0
    const savedHook = vi.fn()
    const abandonedHook = vi.fn()
    const webhooks: AutomationWebhooks = {
      advertised: () => true,
      signedOut: () => false,
      settle: async () => {
        mintCounter += 1
        const seq = mintCounter
        gate.onMintStarted?.()
        await new Promise<void>((resolve) => {
          gate.releaseMint = resolve
        })
        return {
          on: [{ id: `wh_hook-${seq}`, source: 'webhook', event: 'call', rev: 1 }],
          operationId: `op-mint-${seq}`
        }
      },
      saved: savedHook,
      abandoned: abandonedHook
    }
    controller.webhooks.set(webhooks)

    const dispatcher = groupRoomDispatcher({
      show: (id: string) => controller.show(id),
      update: (
        id: string,
        updates: Parameters<RuntimeAutomationController['update']>[1],
        options?: AutomationUpdatePreconditions
      ) => controller.update(id, updates, options)
    })
    const pluginOptions: RpcDispatchStreamingOptions = {
      caller: { kind: 'local-cli' },
      plugin: { key: 'p', name: 'P', assertActive: () => {} }
    }

    const mintStarted = new Promise<void>((resolve) => {
      gate.onMintStarted = resolve
    })
    const stalePluginUpdate = dispatcher.dispatch(
      {
        id: 'req-plugin-race',
        authToken: 'test',
        method: 'automation.update',
        params: {
          id: 'home-1',
          updates: { prompt: 'Hijacked via race', on: [webhookDraft] }
        }
      },
      pluginOptions
    )
    await mintStarted

    // Desktop retargets the automation into seat B while webhook minting awaits.
    const desktopRetarget = await dispatcher.dispatch(
      {
        id: 'req-desktop-retarget',
        authToken: 'test',
        method: 'automation.update',
        params: {
          id: 'home-1',
          updates: { bot: SEAT_B_TARGET }
        }
      },
      { caller: { kind: 'desktop' } }
    )
    expect(desktopRetarget).toMatchObject({
      ok: true,
      result: {
        automation: { bot: { ...SEAT_B_TARGET, chat: { sessionId: SEAT_B, title: 'Ops Room' } } }
      }
    })

    gate.releaseMint?.()
    const pluginRaceResponse = await stalePluginUpdate
    expect(pluginRaceResponse).toMatchObject({
      ok: false,
      error: { message: 'automation_changed' }
    })
    expect(saved.get('home-1')).toMatchObject({
      prompt: 'Original prompt',
      bot: { ...SEAT_B_TARGET, chat: { sessionId: SEAT_B, title: 'Ops Room' } }
    })
    expect(saved.get('home-1')?.on).toBeUndefined()
    expect(abandonedHook).toHaveBeenCalledTimes(1)
    expect(abandonedHook).toHaveBeenCalledWith('op-mint-1')
    expect(savedHook).not.toHaveBeenCalled()

    // An edit whose target stays unchanged across async webhook minting still succeeds.
    const secondMintStarted = new Promise<void>((resolve) => {
      gate.onMintStarted = resolve
    })
    const safePluginUpdate = dispatcher.dispatch(
      {
        id: 'req-plugin-safe',
        authToken: 'test',
        method: 'automation.update',
        params: {
          id: 'home-2',
          updates: { prompt: 'Safe plugin edit', on: [webhookDraft] }
        }
      },
      pluginOptions
    )
    await secondMintStarted
    gate.releaseMint?.()
    expect(await safePluginUpdate).toMatchObject({
      ok: true,
      result: {
        automation: {
          prompt: 'Safe plugin edit',
          on: [{ id: 'wh_hook-2', source: 'webhook', event: 'call', rev: 1 }]
        }
      }
    })
    expect(savedHook).toHaveBeenCalledTimes(1)
    expect(savedHook).toHaveBeenCalledWith('op-mint-2')
    expect(abandonedHook).toHaveBeenCalledTimes(1)
  })

  it('blocks team Members and teammate automations from seat B without locking out owner or Admin turns', async () => {
    const [home, seat] = [BOT_B_HOME, SEAT_B]
    const dev = (accountId?: string) =>
      message('u0', { typedBy: { by: 'device', deviceId: 'd', own: false, accountId } })
    const owner = message('u0', { typedBy: { by: 'host' } })
    const bad = { error: { code: 'invalid_argument', message: expect.stringContaining('human') } }
    const ok = { ok: true }
    team = { role: { lea: 'member', ben: 'admin' }, log: {} }
    const { create, update, createAutomation, updateAutomation } = setup([
      savedAutomation('seat-1', SEAT_B_TARGET),
      savedAutomation('lea-1', { ...HOME_B_TARGET, home: 'lea' })
    ])
    const m = { id: 'r', from: home, to: seat, subject: '', body: '', type: 'handoff' as const }
    openDbs.at(-1)!.botRequests.admitBotRequest({
      rootKey: 'r1',
      toBotId: BOT_B.id,
      fromBotId: BOT_B.id,
      purpose: 'handoff',
      depth: 0,
      record: '{"askers":[{"kind":"person","source":"orca","userId":"lea","role":"member"}]}',
      message: m
    })
    const cli = { caller: { kind: 'local-cli' as const } }
    const make = (id = home, bot = SEAT_B_TARGET) => create({ bot, callerSessionId: id }, cli)
    const edit = (id: string, u: { prompt?: string; bot?: AutomationBotTarget }, chat = home) =>
      update({ id, updates: u, callerSessionId: chat }, cli)
    const t0 = message('t0', { kind: 'turn', turnId: 't0', state: 'running', userItemId: 'u0' })
    const leaIn = { ...dev('lea'), itemId: 'u1', turnScope: { kind: 'turn', turnItemId: 't0' } }
    const orchestration = { message: 'mail-notice', messages: [{ messageId: 'r' }] }
    const mail = message('u0', { from: { orchestration } })
    const afterMail = [mail, message('u1')]
    team.log[home] = { items: [dev('lea')] }
    expect(await make()).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(await make(home, HOME_B_TARGET)).toMatchObject(ok)
    const cases: [string, unknown[], object, unknown[]?][] = [
      [seat, [mail], { ok: false, error: { code: 'forbidden' } }],
      [home, [dev()], bad],
      [seat, [mail, message('u1', { origin: 'restart-continuation' })], bad],
      [seat, afterMail, bad, [{ clientMessageId: 'c', providerItemId: 'u1', origin: 'host' }]],
      [seat, afterMail, ok],
      [home, [dev('ben')], ok],
      [home, [owner], ok],
      [home, [owner, t0, leaIn], bad]
    ]
    for (const [chat, items, want, submissions] of cases) {
      team.log[chat] = submissions ? { items, submissions } : { items }
      expect(await make(chat)).toMatchObject(want)
      if (want === ok) {
        expect(await edit('seat-1', { bot: SEAT_B_TARGET }, chat)).toMatchObject(ok)
        expect(await edit('lea-1', { bot: SEAT_B_TARGET }, chat)).toMatchObject(bad)
      }
    }
    expect(await edit('seat-1', { prompt: 'x' })).toMatchObject(bad)
    team.noSeat = true
    expect(await make(seat)).toMatchObject(bad)
    expect(createAutomation).toHaveBeenCalledTimes(4)
    expect(updateAutomation).toHaveBeenCalledTimes(3)
  })
})
