import { afterEach, describe, expect, it, vi } from 'vitest'
import { UNSET_BOT_SESSION_HOOKS } from '../../../../bots/chats/bot-session-hooks-unset'
import type { AutomationEventTrigger } from '#shared/automation-event-triggers'
import type {
  Automation,
  AutomationBotTarget,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import type {
  AutomationOwnerPrecondition,
  AutomationUpdatePreconditions
} from '#shared/automations/ownership/automation-owner-precondition'
import type { Bot } from '#shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type * as BotReadFor from '../../../../bots/turns/bot-read-for'
import { runtimeBotGroups } from '../../../../bots/groups/bot-group-runtime'
import type { AutomationWebhooks } from '../../../../webhooks/webhook-host-service'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import { RuntimeAutomationController } from '../../../integrations/automations/runtime-automation-controller'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { RpcDispatcher } from '../../dispatcher'
import { AUTOMATION_METHODS } from './automations'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { withInMemorySessions } from '../../../construction/test-context/in-memory-session-store-fixture'
import { noClientBrowserPages } from '../../testing/no-client-browser-pages.test-fixtures'
import { readBotTurn } from '../orchestration/messaging/bot-turn-read'

vi.mock('../orchestration/messaging/bot-turn-read', { spy: true })

// These tests are of who may write to a seat; their chats keep no journal to read a turn from.
vi.mock('../../../../bots/turns/bot-read-for', async (original) => ({
  ...(await original<typeof BotReadFor>()),
  whomCallerWorksFor: async () => undefined
}))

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
  [WORKER_SESSION, 'worktree:repo-1::/repos/one']
])

describe('group room seat automation caller authorization', () => {
  const openDbs: OrchestrationDb[] = []

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    for (const db of openDbs.splice(0)) {
      db.close()
    }
  })

  /** Bots A and B, each seated in one room, with their chats' workspaces readable by session id. */
  function groupRoomDispatcher(automations: Record<string, unknown>): RpcDispatcher {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const getConversation = (sessionId: string) => {
      const workspaceId = SESSION_WORKSPACES.get(sessionId)
      return workspaceId ? { sessionId, location: { workspaceId } } : undefined
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession and the /clear root resolver read only these record lookups.
    const host = {
      deps: {
        store: { getConversation, listConversations: () => [], latestClearedFrom: () => null }
      }
    } as unknown as StructuredAgentSessionHost
    setStructuredAgentSessionHost(host)
    const orchestration = { getOrchestrationDb: () => db, getExistingOrchestrationDb: () => db }
    const hostPart = { getRuntimeId: () => 'test-runtime' }
    const lookAround = { botOfLook: () => null, botOfTidyUp: () => null }
    const bots = {
      lookAround,
      botSessions: UNSET_BOT_SESSION_HOOKS,
      records: {
        enabled: () => true,
        list: () => [BOT_A, BOT_B],
        shareRoles: { hasMembers: () => false, mayHaveMembers: () => false }
      }
    }
    const bare = { listRuns: () => [], ownerPrecondition: () => null }
    const commands = { automations: { ...bare, ...automations } }
    const runtimeFields = {
      parts: { bots, host: hostPart, orchestration, browser: noClientBrowserPages, commands }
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
      options?: RpcDispatchStreamingOptions,
      orchestrationCompatibilityEvidence?: { terminalHandle: string }
    ) =>
      dispatcher.dispatch(
        {
          orchestrationCompatibilityEvidence,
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
          enabled?: boolean
          prompt?: string
          rrule?: string
          bot?: AutomationBotTarget
          on?: AutomationEventTrigger[]
        }
        callerSessionId?: string
        expectedOwner?: AutomationOwnerPrecondition
      },
      options?: RpcDispatchStreamingOptions,
      orchestrationCompatibilityEvidence?: { terminalHandle: string }
    ) =>
      dispatcher.dispatch(
        {
          orchestrationCompatibilityEvidence,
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

  it("refuses results into another chat's thread when it can't tell who asks", async () => {
    const inThread = {
      botId: BOT_B.id,
      runsIn: 'chat' as const,
      chat: { sessionId: BOT_B_SIDE_THREAD, toConversation: true as const },
      resultsTo: 'chat' as const
    }
    const { create, createAutomation, update, updateAutomation } = setup([
      savedAutomation('saved-1', inThread),
      savedAutomation('wait-1', { ...inThread, chat: { ...inThread.chat, homeIfGone: true } })
    ])
    const response = await create(
      {
        bot: {
          botId: BOT_B.id,
          runsIn: 'chat',
          chat: { sessionId: BOT_B_SIDE_THREAD },
          resultsTo: 'thread'
        },
        callerSessionId: BOT_B_HOME
      },
      { caller: { kind: 'local-cli' } }
    )
    expect(response).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("is in that chat's thread") }
    })
    expect(createAutomation).not.toHaveBeenCalled()
    // Nor may they change what is posted there; an edited target names the chat alone.
    const bot = { ...inThread, chat: { sessionId: BOT_B_SIDE_THREAD } }
    for (const updates of [{ prompt: 'Post the plans' }, { prompt: 'Post the plans', bot }]) {
      for (const id of ['saved-1', 'wait-1']) {
        const edited = await update(
          { id, updates, callerSessionId: BOT_B_HOME },
          { caller: { kind: 'local-cli' } }
        )
        expect(edited).toMatchObject({ ok: false })
      }
    }
    expect(updateAutomation).not.toHaveBeenCalled()
  })

  it("asks for a worker's place, and for an edit's saved one, on behalf of whoever its chat acts for", async () => {
    const resultsTo = { channel: 'telegram:1:-100', ref: 'telegram:1:-100' }
    const bot = { botId: BOT_B.id, runsIn: 'new' as const, resultsTo }
    const { create, update, createAutomation, updateAutomation } = setup([
      savedAutomation('saved-1', bot)
    ])
    const [db] = openDbs
    const run = db!.runs.createRun({
      objective: 'look it up',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
    })
    const task = db!.tasks.createTask({ spec: 'look it up', runId: run.id })
    const { dispatch } = db!.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 10,
      taskId: task.id,
      startOptions: {}
    })
    db!.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_worker:22222222-2222-4222-8222-222222222222',
      processIncarnation: 'incarnation-1',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: 'repo-1::/repos/one',
      terminalOwnership: 'created',
      effects: [],
      setupState: 'not_applicable'
    })
    db!.workerDispatches.markWorkerDispatchReady(dispatch.id)
    db!.db
      .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
      .run(BOT_B_HOME, dispatch.id)
    const cli = { caller: { kind: 'local-cli' as const } }
    const worker = { terminalHandle: 'term_worker' }
    const unknown = { askers: [{ kind: 'unknown' }] }
    await create({ bot }, cli, worker)
    expect(createAutomation).toHaveBeenLastCalledWith(expect.objectContaining(unknown))
    await update({ id: 'saved-1', updates: { prompt: 'Post the plans' } }, cli, worker)
    expect(updateAutomation.mock.lastCall?.[1]).toMatchObject(unknown)
    await update({ id: 'saved-1', updates: { enabled: false } }, cli, worker)
    expect(updateAutomation.mock.lastCall?.[1]).not.toHaveProperty('askers')
    // The owner opened the chat; Sam asks in it now, or Sam's message was carried into the turn.
    const owner = { kind: 'owner' as const }
    const sam = {
      kind: 'person' as const,
      source: 'telegram' as const,
      userId: '6001',
      workspaceId: null,
      role: 'member' as const
    }
    const asksNow = (askers: BotRequestAsker[], carried?: BotRequestAsker[]) => {
      const turn = { askers, askedBy: askers, carried, rootItemId: null, request: null }
      vi.mocked(readBotTurn).mockResolvedValue({
        turn: { ...turn, actingOnRequestId: null, requestIds: [], wokenAt: null },
        conversation: null,
        actsFor: [owner],
        triggeredBy: null
      })
    }
    for (const [askers, carried] of [[[sam]], [[owner], [sam]]]) {
      asksNow(askers!, carried)
      await create({ bot }, cli, worker)
      expect(createAutomation.mock.lastCall?.[0]).toMatchObject({
        askers: expect.arrayContaining([sam])
      })
    }
    asksNow([owner])
    await create({ bot }, cli, worker)
    expect(createAutomation.mock.lastCall?.[0]).not.toHaveProperty('askers')
    vi.mocked(readBotTurn).mockReset()
    // The owner's own shell is nobody else's worker.
    await create({ bot }, cli)
    expect(createAutomation.mock.lastCall?.[0]).not.toHaveProperty('askers')
  })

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

  it("refuses a program's agent change once a person has saved a permission meanwhile", async () => {
    const { bot: _bot, ...plain } = savedAutomation('repo-1', HOME_B_TARGET)
    let saved: Automation = plain
    const written = vi.fn((_id: string, updates: AutomationUpdateInput) => ({
      ...saved,
      ...updates
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Exercises RuntimeAutomationController.update with an in-memory store.
    const store = withInMemorySessions({
      getSettings: () => ({}),
      getBots: () => [],
      listAutomations: () => [saved],
      updateAutomation: written
    }) as unknown as RuntimeStore
    const unexpected = async () => {
      throw new Error('unexpected lookup')
    }
    const controller = new RuntimeAutomationController(store, {
      showRepo: unexpected,
      showManagedWorktree: unexpected
    })
    const dispatcher = groupRoomDispatcher({
      show: (id: string) => controller.show(id),
      update: (...args: Parameters<RuntimeAutomationController['update']>) => {
        // Saved after the update read the record, before it writes.
        const updating = controller.update(...args)
        saved = { ...saved, launchPreferences: { permissionMode: 'ask' } }
        return updating
      }
    })
    const response = await dispatcher.dispatch(
      {
        id: 'req-agent-race',
        authToken: 'test',
        method: 'automation.update',
        params: { id: 'repo-1', updates: { agentId: 'codex' } }
      },
      { caller: { kind: 'local-cli' } }
    )
    expect(response).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Only a person using Orca') }
    })
    expect(written).not.toHaveBeenCalled()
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
})
