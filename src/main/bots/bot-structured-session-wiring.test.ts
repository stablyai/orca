import { createSessionLaunchedToolsStore } from '../mcp-servers/session-mcp-launch'
import { advanceBotToolsEpoch, botToolsEpoch } from './bot-tools-revision'
import { currentBotToolsRevision } from './bot-tools-file'
import { createBotLaunchSessionTracker } from './bot-launch-session-tracker'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { claudeProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { CLAUDE_STRUCTURED_AGENT } from '../claude/structured/claude-structured-agent-definition'
import { launchToolsRefreshDue } from '../native-chat/agent-session-wire/delivery/structured-agent-session-delivery-loop-deps'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { retireOutgrownStructuredAgentSessionChild } from '../native-chat/agent-session-wire/recovery/structured-agent-session-outgrown-child'
import { composeStructuredLaunchRead } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { mintStructuredAgentSessionStartupAttempt } from '../native-chat/agent-session-wire/startup/structured-agent-session-startup-attempt-mint'
import { applySavedBotUpdate } from './bot-controller-store'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import { makeTestBot } from './bot.test-fixture'
import { botStartOptions } from './bot-start-options'
import { createBotMemoryRecord } from './bot-memory-record'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'

type OutgrownSession = NonNullable<Parameters<typeof retireOutgrownStructuredAgentSessionChild>[1]>

function idleOutgrownSession(): OutgrownSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: retirement reads only the child's identity, phase, fence, close, revision and these journal reads.
  return {
    child: { phase: 'ready', fence: 1 },
    operationalRevision: 0,
    journal: {
      cursor: () => ({ epoch: 'e', sequence: 1 }),
      physicalCursor: () => ({ epoch: 'e', sequence: 1 }),
      reads: {
        outgrownChild: async () => ({
          signedOut: false,
          usageLimited: false,
          nextMessage: null,
          newestTurnCompletedAt: undefined
        })
      }
    }
  } as unknown as OutgrownSession
}

async function runRetirement(
  sessionId: string,
  launchToolsChanged: () => Promise<boolean>
): Promise<boolean> {
  let stopped = false
  await retireOutgrownStructuredAgentSessionChild(sessionId, idleOutgrownSession(), {
    work: {
      currentWork: async () => ({
        kind: 'child-work',
        working: false,
        activeTurn: false,
        actionablePrompt: false,
        newestTurnCompletedAt: undefined
      }),
      childWork: () => [],
      childWorkOpen: () => false,
      providerHoldsDispatch: () => false
    },
    launchToolsChanged,
    stopAgent: async (_id, onlyIf) => {
      stopped = !onlyIf || onlyIf()
    },
    logger: { warn: vi.fn(), error: vi.fn() }
  })
  return stopped
}

function makeWiring(
  getBot: () => Bot,
  defaultModel?: string,
  recordStore?: () => QueuedMessageTestRig['store'] | null
) {
  return botStructuredSessionWiring({
    recordStore,
    store: () => ({
      getBots: () => [getBot()],
      getSettings: () => ({ agentLaunchChoices: { claude: { model: defaultModel } } }),
      getRepos: () => [],
      getProjects: () => [],
      getProjectHostSetups: () => []
    }),
    bots: {
      endFirstRun: async () => {},
      memory: createBotMemoryRecord({
        readText: async () => null,
        replaceText: async () => false,
        writeText: async () => true
      })
    },
    chats: NO_BOT_CHAT_JOURNAL,
    work: {
      turnNote: async () => null,
      handedOver: () => {},
      turnEnded: () => {}
    },
    lookAround: {
      botOfLook: () => null,
      botOfTidyUp: () => null,
      lookTurnIsQuiet: () => false
    },
    turnReplied: () => {}
  })
}

function makeUpdateBotContext(
  getBot: () => Bot,
  setBot: (next: Bot) => void,
  store: QueuedMessageTestRig['store']
): Parameters<typeof updateBot>[1] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads only these runtime members.
  return {
    callerScope: { kind: 'desktop' },
    runtime: {
      bots: {
        list: () => [getBot()],
        update: async (_id: string, edit: (saved: Bot) => { launch?: Bot['launch'] | null }) => {
          const current = getBot()
          const patch = edit(current)
          const next = applySavedBotUpdate(current, patch, false)
          setBot(next)
          return next
        }
      },
      listWorkspaceStructuredSessions: async (worktreeId: string) => ({
        sessionIds: store
          .listRecords()
          .filter((record) => record.location.workspaceId === worktreeId)
          .map((record) => record.sessionId),
        hasUnreadable: false
      }),
      openAgentSessionRecordStore: async () => store
    }
  } as unknown as Parameters<typeof updateBot>[1]
}

describe('botStructuredSessionWiring launch change retirement', () => {
  let rig: QueuedMessageTestRig | undefined

  afterEach(async () => {
    await rig?.dispose()
    rig = undefined
  })

  it.each([undefined, 'claude-haiku'])(
    'retires a cleared launch once with global default %s',
    async (defaultModel) => {
      let bot = makeTestBot({
        agent: 'claude',
        launch: { model: 'claude-opus' },
        launchRevision: 1
      })
      const tools = makeWiring(() => bot, defaultModel).launchTools
      const sessionId = 'clear-chat'
      const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
      const record = {
        ...base,
        provider: 'claude' as const,
        botLaunchRevision: 1,
        location: {
          ...base.location,
          workspaceKind: 'folder' as const,
          workspaceId: folderWorkspaceKey(bot.folderWorkspaceId)
        }
      }
      const firstOptions = { model: 'claude-opus' }
      const first = tools.captureBotLaunchSnapshot?.(
        { ...record, options: firstOptions },
        firstOptions
      )
      tools.noteLaunched?.(sessionId, 'old', first)
      // Churn exited historical sessions while the original child stays alive.
      for (let n = 0; n <= 2_000; n++) {
        tools.noteLaunched?.(String(n), 'ended', first)
        tools.releaseLaunchGeneration?.(String(n), 'ended')
      }
      bot = { ...bot, launch: undefined, launchRevision: 2 }
      expect(await runRetirement(sessionId, () => tools.changed(sessionId))).toBe(true)
      const nextOptions = defaultModel ? { model: defaultModel } : undefined
      const next = tools.captureBotLaunchSnapshot?.(
        { ...record, options: nextOptions, botLaunchRevision: 2 },
        nextOptions
      )
      tools.noteLaunched?.(sessionId, 'replacement', next)
      tools.releaseLaunchGeneration?.(sessionId, 'old')
      expect(await runRetirement(sessionId, () => tools.changed(sessionId))).toBe(false)
      bot = { ...bot, launch: { model: 'claude-sonnet' }, launchRevision: 3 }
      expect(tools.outdated(sessionId)).toBe(true)
      tools.releaseLaunchGeneration?.(sessionId, 'replacement')
      expect(tools.outdated(sessionId)).toBe(false)
    }
  )

  it.each([
    {
      edit: 'clear without defaults',
      launch: undefined,
      defaultModel: undefined,
      replacement: undefined
    },
    {
      edit: 'model removal with a global default',
      launch: { options: { effort: 'high' } },
      defaultModel: 'claude-sonnet-4-6',
      replacement: { model: 'claude-sonnet-4-6', effort: 'high' }
    }
  ])(
    'retires an in-flight child after a concurrent $edit',
    async ({ launch, defaultModel, replacement }) => {
      const initialLaunch = { model: 'claude-opus', options: { effort: 'high' } }
      let bot = makeTestBot({ agent: 'claude', launch: initialLaunch, launchRevision: 1 })
      const tools = makeWiring(() => bot, defaultModel).launchTools
      const sessionId = 'in-flight-launch'
      const record = {
        provider: 'claude' as const,
        botLaunchRevision: 1,
        location: {
          ...HOST_TEST_LOCATION,
          workspaceKind: 'folder' as const,
          workspaceId: folderWorkspaceKey(bot.folderWorkspaceId)
        }
      }
      const startupOptions = { model: 'claude-opus', effort: 'high' }
      bot = { ...bot, launch, launchRevision: 2 }
      const inFlight = tools.captureBotLaunchSnapshot?.(
        { ...record, options: startupOptions },
        startupOptions
      )
      tools.noteLaunched?.(sessionId, 'in-flight', inFlight)
      expect(await runRetirement(sessionId, () => tools.changed(sessionId))).toBe(true)

      bot = { ...bot, launch: initialLaunch, launchRevision: 3 }
      expect(tools.outdated(sessionId)).toBe(false)

      bot = { ...bot, launch, launchRevision: 4 }
      const next = tools.captureBotLaunchSnapshot?.(
        { ...record, options: replacement, botLaunchRevision: 4 },
        replacement
      )
      expect(next?.appliedRevision).toBe(4)
      tools.noteLaunched?.(sessionId, 'replacement', next)
      expect(await runRetirement(sessionId, () => tools.changed(sessionId))).toBe(false)
    }
  )

  it('marks a live session outgrown when bot.launch changes, and clears after relaunch', async () => {
    let bot = makeTestBot({
      id: 'bot-hb',
      agent: 'antigravity',
      folderWorkspaceId: 'home-hb',
      launch: { model: 'gemini-4-neon' }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const sessionId = 'bot-home-session-1'
    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    const location = { ...base.location, workspaceId: home, workspaceKind: 'folder' as const }

    const wiring = makeWiring(() => bot)
    const refreshDue = launchToolsRefreshDue(wiring.launchTools, async () => false)!

    // Real child publish records the attempt's captured bot-owned launch seed.
    wiring.launchTools.noteLaunched?.(
      sessionId,
      null,
      wiring.launchTools.captureBotLaunchSnapshot?.(
        { provider: 'antigravity', location },
        { model: 'gemini-4-neon' }
      )
    )
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)
    expect(await refreshDue(sessionId, 'm1')).toBe('not-due')
    expect(await runRetirement(sessionId, () => wiring.launchTools.changed(sessionId))).toBe(false)

    // Owner switches the bot's model in settings.
    bot = { ...bot, launch: { model: 'gemini-4-hydrogen' } }
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)
    expect(await refreshDue(sessionId, 'm2')).toBe('due')
    expect(await runRetirement(sessionId, () => wiring.launchTools.changed(sessionId))).toBe(true)

    // Next turn relaunches the child on the new seed, clearing drift so subsequent turns stay warm.
    wiring.launchTools.noteLaunched?.(
      sessionId,
      null,
      wiring.launchTools.captureBotLaunchSnapshot?.(
        { provider: 'antigravity', location },
        { model: 'gemini-4-hydrogen' }
      )
    )
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)
    expect(await refreshDue(sessionId, 'm3')).toBe('not-due')
    expect(await runRetirement(sessionId, () => wiring.launchTools.changed(sessionId))).toBe(false)

    // Switching the bot to a different agent (clearing launch) does not retire the old-provider session.
    bot = { ...bot, agent: 'codex', launch: undefined }
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)
  })

  it('keeps an option-only bot with a global default model warm across repeated publishes without masking real A->B drift', async () => {
    let bot = makeTestBot({
      id: 'bot-option-only',
      agent: 'claude',
      folderWorkspaceId: 'home-option-only',
      launch: { options: { effort: 'high' } }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const sessionId = 'bot-background-default-model'
    const rawStart = botStartOptions(
      () => ({ agentLaunchChoices: { claude: { model: 'claude-sonnet-4-6' } } }),
      bot,
      true
    )
    const options = supportedStructuredSeedOptions('claude', rawStart)
    expect(options).toEqual({ model: 'claude-sonnet-4-6', effort: 'high' })

    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    const record = {
      ...base,
      provider: 'claude' as const,
      options,
      location: { ...base.location, workspaceId: home, workspaceKind: 'folder' as const }
    }
    const wiring = makeWiring(() => bot)
    const refreshDue = launchToolsRefreshDue(wiring.launchTools, async () => false)!

    // 1. Capture bot-owned seed at acquisition: excludes global default model and provider fastMode.
    const capturedSeed = wiring.launchTools.captureBotLaunchSnapshot?.(record, record.options)
    expect(capturedSeed?.actualLaunched).toMatchObject({ effort: 'high' })
    const attempt = mintStructuredAgentSessionStartupAttempt({
      record,
      identity: {
        sessionId,
        workspaceId: home,
        hostId: record.location.executionHostId,
        agent: 'claude',
        providerHandle: null
      },
      spawnToken: 'spawn-option-only-1',
      botLaunchSnapshot: capturedSeed
    })
    expect(attempt.botLaunchSnapshot?.actualLaunched).toMatchObject({ effort: 'high' })

    // Publishing twice with no config change stays warm (outdated=false, changed=false, not-due).
    for (let generation = 0; generation < 2; generation++) {
      wiring.launchTools.noteLaunched?.(sessionId, null, attempt.botLaunchSnapshot)
      expect(wiring.launchTools.outdated(sessionId)).toBe(false)
      expect(await wiring.launchTools.changed(sessionId)).toBe(false)
      expect(await refreshDue(sessionId, `turn-${generation}`)).toBe('not-due')
      expect([...((await wiring.launchTools.hostChanges?.(sessionId)) ?? new Map())]).toEqual([])
    }

    // 2. Mid-startup edit (high -> low) after attempt capture MUST NOT be masked at publish time.
    bot = { ...bot, launch: { options: { effort: 'low' } } }
    wiring.launchTools.noteLaunched?.(sessionId, null, attempt.botLaunchSnapshot)
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)
    expect(await refreshDue(sessionId, 'turn-after-mid-edit')).toBe('due')

    // 3. Stale record (still effort:'high') captured when bot is already effort:'low' still reports drift.
    const staleCaptured = wiring.launchTools.captureBotLaunchSnapshot?.(record, record.options)
    expect(staleCaptured?.actualLaunched).toMatchObject({ effort: 'high' })
    wiring.launchTools.noteLaunched?.(sessionId, null, staleCaptured)
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)

    // 4. Publishing a new attempt actually launched with effort:'low' clears drift cleanly.
    const updatedRecord = { ...record, options: { model: 'claude-sonnet-4-6', effort: 'low' } }
    const nextCaptured = wiring.launchTools.captureBotLaunchSnapshot?.(
      updatedRecord,
      updatedRecord.options
    )
    expect(nextCaptured?.actualLaunched).toMatchObject({ effort: 'low' })
    wiring.launchTools.noteLaunched?.(sessionId, null, nextCaptured)
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)
    expect(await refreshDue(sessionId, 'turn-after-b-published')).toBe('not-due')
  })

  it('keeps the warm launch snapshot intact across unsealed composeStructuredLaunchRead (copy/read) and swaps the child on the next turn', async () => {
    let bot = makeTestBot({
      id: 'bot-copy-read',
      agent: 'claude',
      folderWorkspaceId: 'home-copy-read',
      launch: { model: 'claude-sonnet-4-5' }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const location = { ...HOST_TEST_LOCATION, workspaceId: home, workspaceKind: 'folder' as const }
    const wiring = makeWiring(() => bot)

    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      location,
      attach: { options: { model: 'claude-sonnet-4-5', permissionMode: 'auto' } },
      hostDeps: { launchTools: wiring.launchTools }
    })
    rig = current

    // 1. Warm child A starts via real publishAttachedChild (Claude synthetic fastMode:'false' must not false-trigger).
    const turn1Id = await current.workingSend()
    await current.settleAccepted(turn1Id, 'turn1-done')
    expect(current.starts).toHaveBeenCalledTimes(1)
    expect(wiring.launchTools.outdated(HOST_TEST_SESSION)).toBe(false)
    expect(await wiring.launchTools.changed(HOST_TEST_SESSION)).toBe(false)

    // 2. Owner saves bot launch A -> B; warm child A is now outdated.
    await updateBot(
      { botId: bot.id, updates: { launch: { model: 'claude-opus-4-6' } } },
      makeUpdateBotContext(
        () => bot,
        (next) => {
          bot = next
        },
        current.store
      )
    )
    expect(current.store.getRecord(HOST_TEST_SESSION)?.options).toEqual({
      model: 'claude-opus-4-6'
    })
    expect(wiring.launchTools.outdated(HOST_TEST_SESSION)).toBe(true)
    expect(await wiring.launchTools.changed(HOST_TEST_SESSION)).toBe(true)

    // 3. Unsealed composeStructuredLaunchRead (ACP conversation copy path) calls prepareSessionLaunch
    //    with NO spawn/acquire -> MUST NOT overwrite the warm A snapshot with B!
    const prepareLaunchSpy = vi.fn(wiring.prepareSessionLaunch)
    const readLaunch = composeStructuredLaunchRead<{
      options: Readonly<Record<string, string>> | undefined
    }>(
      CLAUDE_STRUCTURED_AGENT,
      {
        store: current.store,
        resolveWorkspacePath: async () => '/tmp/home-copy-read',
        resolveBaseEnvironment: async () => ({}),
        resolveAgentEnvironment: async () => ({}),
        prepareLaunch: prepareLaunchSpy
      },
      async (basis) => ({
        launch: { options: basis.record.options },
        env: {},
        inheritedEnvToDelete: []
      })
    )
    const readResult = await readLaunch({
      sessionId: HOST_TEST_SESSION,
      workspaceId: home,
      hostId: location.executionHostId,
      agent: 'claude',
      providerHandle: claudeProviderHandle(HOST_TEST_THREAD, null)
    })
    expect(readResult.options).toEqual({ model: 'claude-opus-4-6' })
    expect(prepareLaunchSpy).toHaveBeenCalledTimes(1)
    expect(current.starts).toHaveBeenCalledTimes(1)
    expect(wiring.launchTools.outdated(HOST_TEST_SESSION)).toBe(true)
    expect(await wiring.launchTools.changed(HOST_TEST_SESSION)).toBe(true)

    // 4. Next turn retires warm child A, starts child B, and clears drift for Turn 3.
    const turn2 = current.send('Next turn picks up B')
    expect(await turn2.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
    expect(current.starts).toHaveBeenCalledTimes(2)
    expect(current.dispatch.mock.calls[1]?.[0].executionOptions).toMatchObject({
      model: 'claude-opus-4-6'
    })
    expect(wiring.launchTools.outdated(HOST_TEST_SESSION)).toBe(false)
    expect(await wiring.launchTools.changed(HOST_TEST_SESSION)).toBe(false)
    await current.settleAccepted(turn2.id, 'turn2-done')

    // Turn 3 stays warm on child B with no extra restart.
    const turn3 = current.send('Turn 3 stays warm on B')
    expect(await turn3.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(3))
    expect(current.starts).toHaveBeenCalledTimes(2)
    await current.settleAccepted(turn3.id, 'turn3-done')
  })

  it.each([{ model: 'claude-sonnet-4-6' }, null])(
    'uses a deferred bot launch change on the first send (%j)',
    async (launch) => {
      const oldOptions = { model: 'claude-opus-4-6' }
      let bot = makeTestBot({ agent: 'claude', launch: oldOptions, launchRevision: 1 })
      const wiring = makeWiring(
        () => bot,
        undefined,
        () => rig?.store ?? null
      )
      const acquisitions: (Readonly<Record<string, string>> | undefined)[] = []
      const current = await createQueuedMessageTestRig({
        agent: 'claude',
        restartable: true,
        location: {
          ...HOST_TEST_LOCATION,
          workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
          workspaceKind: 'folder'
        },
        attach: { options: { ...oldOptions, permissionMode: 'auto' }, botLaunchRevision: 1 },
        hostDeps: {
          launchTools: wiring.launchTools,
          reconcileBotSessionLaunch: wiring.reconcileBotSessionLaunch
        },
        wrapAdapter: (scripted) => ({
          ...scripted,
          acquire: async (input) => {
            acquisitions.push(input.options)
            return scripted.acquire(input)
          }
        })
      })
      rig = current
      const first = await current.workingSend()
      expect(acquisitions[0]?.model).toBe(oldOptions.model)
      await current.settleAccepted(first, 'before-deferred-edit')
      const context = makeUpdateBotContext(
        () => bot,
        (next) => {
          bot = next
        },
        current.store
      )
      vi.spyOn(context.runtime, 'listWorkspaceStructuredSessions').mockRejectedValueOnce(
        new Error('enumeration unavailable')
      )
      await updateBot({ botId: bot.id, updates: { launch } }, context)
      const readRecord = () => current.store.getRecord(HOST_TEST_SESSION)
      expect(readRecord()).toMatchObject({ options: oldOptions, botLaunchRevision: 1 })

      const second = current.send('First send after the deferred edit')
      expect(await second.result).toMatchObject({ ok: true })
      await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
      expect(current.dispatch.mock.calls[1]?.[0].clientMessageId).toBe(second.id)
      expect(current.dispatch.mock.calls[1]?.[0].executionOptions?.model).toBe(launch?.model)
      expect(acquisitions[1]?.model).toBe(launch?.model)
      await current.settleAccepted(second.id, 'after-deferred-edit')

      const third = current.send('Next send reuses the replacement child', undefined, {
        fence: readRecord()!.lease.runtimeFence
      })
      expect(await third.result).toMatchObject({ ok: true })
      await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(3))
      expect(current.dispatch.mock.calls[2]?.[0].clientMessageId).toBe(third.id)
      expect(current.dispatch.mock.calls[2]?.[0].executionOptions?.model).toBe(launch?.model)
      await current.settleAccepted(third.id, 'warm-after-deferred-edit')
      expect(current.starts).toHaveBeenCalledTimes(2)
      const observed = await openTestAgentSessionRecordStore(current.root, { mode: 'observe' })
      const persisted = observed.getRecord(HOST_TEST_SESSION)
      expect(persisted?.botLaunchRevision).toBe(2)
      expect(launch ? persisted?.options?.model : persisted?.options).toBe(launch?.model)
    }
  )

  it.each(['model', 'Fast mode'] as const)(
    'delivers an already queued turn once across an MCP edit and a %s change',
    async (changeKind) => {
      const model = 'claude-sonnet-4-5'
      const nextModel = changeKind === 'model' ? 'claude-opus-4-6' : model
      const fastMode = changeKind === 'Fast mode' ? 'true' : 'false'
      const options = { model, fastMode }
      const acquisitions: (Readonly<Record<string, string>> | undefined)[] = []
      let bot = makeTestBot({
        id: 'bot-mcp-edit',
        agent: 'claude',
        folderWorkspaceId: 'home-mcp-edit',
        launch: { model, options: { fastMode } },
        launchRevision: 1
      })
      const home = folderWorkspaceKey(bot.folderWorkspaceId)
      const wiring = makeWiring(
        () => bot,
        undefined,
        () => rig?.store ?? null
      )
      const launchedTools = createSessionLaunchedToolsStore()
      const launchTools = createBotLaunchSessionTracker(
        () => bot,
        () => bot
      ).launchTools(launchedTools, () => null)
      const current = await createQueuedMessageTestRig({
        agent: 'claude',
        restartable: true,
        location: { ...HOST_TEST_LOCATION, workspaceId: home, workspaceKind: 'folder' },
        attach: { options: { ...options, permissionMode: 'auto' }, botLaunchRevision: 1 },
        hostDeps: { launchTools, reconcileBotSessionLaunch: wiring.reconcileBotSessionLaunch },
        wrapAdapter: (scripted) => ({
          ...scripted,
          acquire: async (input) => {
            acquisitions.push(input.options)
            return scripted.acquire(input)
          },
          open: async (input) => {
            const opened = await scripted.open(input)
            launchedTools.set(input.sessionId, {
              bot: {
                folder: home,
                revision: await currentBotToolsRevision(home),
                epoch: botToolsEpoch(home)
              },
              host: null
            })
            return opened
          }
        })
      })
      rig = current
      const active = await current.workingSend()
      const queued = current.send('Already queued before the edit', 'queue-if-active', {
        carried: options
      })
      expect(await queued.result).toMatchObject({ ok: true })
      advanceBotToolsEpoch(home)
      await updateBot(
        {
          botId: bot.id,
          updates: { launch: { model: nextModel, options: { fastMode: 'false' } } }
        },
        makeUpdateBotContext(
          () => bot,
          (next) => {
            bot = next
          },
          current.store
        )
      )
      expect(await launchTools.hostChanges?.(HOST_TEST_SESSION)).toEqual(new Map())
      await current.settleAccepted(active, 'first-done')
      await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
      const handoff = await current.handoffId(queued.id)
      expect(current.dispatch.mock.calls[1]?.[0]).toMatchObject({
        clientMessageId: handoff,
        executionOptions: options
      })
      expect(current.starts).toHaveBeenCalledTimes(2)
      expect(acquisitions[1]).toMatchObject(options)
      await current.settleAccepted(handoff, 'queued-done')
      const readRecord = () => current.store.getRecord(HOST_TEST_SESSION)!
      const next = current.send('Composed after the edit', undefined, {
        fence: readRecord().lease.runtimeFence
      })
      expect(await next.result).toMatchObject({ ok: true })
      await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(3))
      const newOptions = { model: nextModel, fastMode: 'false' }
      expect(current.dispatch.mock.calls[2]?.[0]).toMatchObject({
        clientMessageId: next.id,
        executionOptions: newOptions
      })
      expect(current.starts).toHaveBeenCalledTimes(3)
      expect(acquisitions[2]).toMatchObject(newOptions)
      await current.settleAccepted(next.id, 'next-done')

      const warm = current.send('Warm after the edit', undefined, {
        fence: readRecord().lease.runtimeFence
      })
      expect(await warm.result).toMatchObject({ ok: true })
      await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(4))
      expect(current.dispatch.mock.calls[3]?.[0]).toMatchObject({
        clientMessageId: warm.id,
        executionOptions: newOptions
      })
      await current.settleAccepted(warm.id, 'warm-done')
      expect(current.starts).toHaveBeenCalledTimes(3)
      const observed = await openTestAgentSessionRecordStore(current.root, { mode: 'observe' })
      expect(observed.getRecord(HOST_TEST_SESSION)).toMatchObject({
        botLaunchRevision: 2,
        options: newOptions
      })
    }
  )

  it('does not refresh the launch snapshot when child acquisition fails before publish', async () => {
    let bot = makeTestBot({
      id: 'bot-failed-launch',
      agent: 'claude',
      folderWorkspaceId: 'home-failed-launch',
      launch: { model: 'claude-sonnet-4-5' }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const location = { ...HOST_TEST_LOCATION, workspaceId: home, workspaceKind: 'folder' as const }
    const wiring = makeWiring(() => bot)
    let failNextAcquire = false
    const prepareLaunchSpy = vi.fn(wiring.prepareSessionLaunch)

    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      location,
      attach: { options: { model: 'claude-sonnet-4-5', permissionMode: 'auto' } },
      wrapAdapter: (scripted) => ({
        ...scripted,
        acquire: async (input) => {
          const record = rig?.store.getRecord(input.identity.sessionId)
          if (record) {
            await prepareLaunchSpy(record, '/tmp/home-failed-launch')
          }
          if (failNextAcquire) {
            failNextAcquire = false
            throw new Error('spawn_failed_before_publish')
          }
          return scripted.acquire(input)
        }
      }),
      hostDeps: { launchTools: wiring.launchTools }
    })
    rig = current

    // 1. Warm child A starts and settles Turn 1.
    const turn1Id = await current.workingSend()
    await current.settleAccepted(turn1Id, 'turn1-done')
    expect(current.starts).toHaveBeenCalledTimes(1)
    expect(wiring.launchTools.outdated(HOST_TEST_SESSION)).toBe(false)

    // 2. Owner saves bot launch A -> B.
    await updateBot(
      { botId: bot.id, updates: { launch: { model: 'claude-opus-4-6' } } },
      makeUpdateBotContext(
        () => bot,
        (next) => {
          bot = next
        },
        current.store
      )
    )
    expect(wiring.launchTools.outdated(HOST_TEST_SESSION)).toBe(true)
    expect(await wiring.launchTools.changed(HOST_TEST_SESSION)).toBe(true)

    // 3. Failed relaunch attempt (prepareSessionLaunch runs with record B, then acquire throws before publish)
    //    must leave no generation after A exits and B fails to publish.
    failNextAcquire = true
    const failedTurn = current.send('Turn 2 hits failed acquire')
    await failedTurn.result
    await eventually(() => {
      expect(failNextAcquire).toBe(false)
      expect(current.store.getRecord(HOST_TEST_SESSION)?.lease.claimStatus).toBe('released')
    })
    expect(prepareLaunchSpy).toHaveBeenCalledTimes(1)
    expect(wiring.launchTools.outdated(HOST_TEST_SESSION)).toBe(false)
    expect(await wiring.launchTools.changed(HOST_TEST_SESSION)).toBe(false)

    // 4. Once launch succeeds, child B is published and snapshot updates cleanly to B.
    const fenceAfterFailure = current.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence
    const recoveredTurn = current.send('Turn 3 succeeds on B', undefined, {
      fence: fenceAfterFailure
    })
    expect(await recoveredTurn.result).toMatchObject({ ok: true })
    await eventually(() => {
      const matches = current.dispatch.mock.calls.filter(
        ([call]) => call.clientMessageId === recoveredTurn.id
      )
      expect(matches).toHaveLength(1)
    })
    const recoveredCall = current.dispatch.mock.calls.find(
      ([call]) => call.clientMessageId === recoveredTurn.id
    )![0]
    expect(recoveredCall.executionOptions).toMatchObject({ model: 'claude-opus-4-6' })
    expect(wiring.launchTools.outdated(HOST_TEST_SESSION)).toBe(false)
    expect(await wiring.launchTools.changed(HOST_TEST_SESSION)).toBe(false)
    await current.settleAccepted(recoveredTurn.id, 'turn3-done')
  })

  it('retires a warm Fast-on session when the bot switches Fast off explicitly', async () => {
    let bot = makeTestBot({
      id: 'bot-fast-toggle',
      agent: 'claude',
      folderWorkspaceId: 'home-fast-toggle',
      launch: { options: { fastMode: 'true' } }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const sessionId = 'bot-fast-toggle-session'
    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    const location = { ...base.location, workspaceId: home, workspaceKind: 'folder' as const }
    const wiring = makeWiring(() => bot)
    const refreshDue = launchToolsRefreshDue(wiring.launchTools, async () => false)!

    wiring.launchTools.noteLaunched?.(
      sessionId,
      null,
      wiring.launchTools.captureBotLaunchSnapshot?.(
        { provider: 'claude', location },
        { fastMode: 'true' }
      )
    )
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)

    // Explicit Fast off normalizes to an empty seed, yet it is still a bot-owned change and must retire.
    bot = { ...bot, launch: { options: { fastMode: 'false' } } }
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)
    expect(await refreshDue(sessionId, 'fast-off')).toBe('due')

    // The next child publishes with Fast off: the snapshot is the empty bot-owned seed and stays warm.
    wiring.launchTools.noteLaunched?.(
      sessionId,
      null,
      wiring.launchTools.captureBotLaunchSnapshot?.({ provider: 'claude', location }, {})
    )
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)
    expect(await refreshDue(sessionId, 'fast-off-warm')).toBe('not-due')
  })

  it('does not retire or churn a session whose bot starts with explicit Fast off', async () => {
    const bot = makeTestBot({
      id: 'bot-fast-off',
      agent: 'claude',
      folderWorkspaceId: 'home-fast-off',
      launch: { options: { fastMode: 'false' } }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const sessionId = 'bot-fast-off-session'
    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    const location = { ...base.location, workspaceId: home, workspaceKind: 'folder' as const }
    const wiring = makeWiring(() => bot)
    const refreshDue = launchToolsRefreshDue(wiring.launchTools, async () => false)!

    for (let generation = 0; generation < 2; generation++) {
      wiring.launchTools.noteLaunched?.(
        sessionId,
        null,
        wiring.launchTools.captureBotLaunchSnapshot?.({ provider: 'claude', location }, {})
      )
      expect(wiring.launchTools.outdated(sessionId)).toBe(false)
      expect(await wiring.launchTools.changed(sessionId)).toBe(false)
      expect(await refreshDue(sessionId, `fast-off-${generation}`)).toBe('not-due')
    }
  })

  it("captures the attempt's actual Fast on even after the bot saves an explicit Fast off", async () => {
    const bot = makeTestBot({
      id: 'bot-fast-capture',
      agent: 'claude',
      folderWorkspaceId: 'home-fast-capture',
      launch: { options: { fastMode: 'false' } }
    })
    const home = folderWorkspaceKey(bot.folderWorkspaceId)
    const sessionId = 'bot-fast-capture-session'
    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    const location = { ...base.location, workspaceId: home, workspaceKind: 'folder' as const }
    const wiring = makeWiring(() => bot)
    const refreshDue = launchToolsRefreshDue(wiring.launchTools, async () => false)!

    // The attempt was fixed with Fast on before the owner saved Fast off.
    const record = {
      ...base,
      provider: 'claude' as const,
      options: { fastMode: 'true' },
      location
    }
    const captured = wiring.launchTools.captureBotLaunchSnapshot?.(record, record.options)
    expect(captured?.actualLaunched).toMatchObject({ fastMode: 'true' })

    wiring.launchTools.noteLaunched?.(sessionId, null, captured)
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)
    expect(await refreshDue(sessionId, 'capture-fast-on')).toBe('due')
  })
})
