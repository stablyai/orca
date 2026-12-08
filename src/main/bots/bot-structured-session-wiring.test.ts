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
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { mintStructuredAgentSessionStartupAttempt } from '../native-chat/agent-session-wire/startup/structured-agent-session-startup-attempt-mint'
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

function makeWiring(getBot: () => Bot) {
  return botStructuredSessionWiring({
    store: () => ({
      getBots: () => [getBot()],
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
        update: async (_id: string, edit: (saved: Bot) => { launch?: Bot['launch'] | null }) => {
          const current = getBot()
          const patch = edit(current)
          const next: Bot = {
            ...current,
            launch: patch.launch ?? undefined
          }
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
    wiring.launchTools.noteLaunched?.({
      sessionId,
      provider: 'antigravity',
      location,
      botLaunchSeed: { model: 'gemini-4-neon' }
    })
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
    wiring.launchTools.noteLaunched?.({
      sessionId,
      provider: 'antigravity',
      location,
      botLaunchSeed: { model: 'gemini-4-hydrogen' }
    })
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
    const capturedSeed = wiring.launchTools.captureBotLaunchSeed?.(record, record.options)
    expect(capturedSeed).toEqual({ effort: 'high' })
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
      botLaunchSeed: capturedSeed
    })
    expect(attempt.botLaunchSeed).toEqual({ effort: 'high' })

    // Publishing twice with no config change stays warm (outdated=false, changed=false, not-due).
    for (let generation = 0; generation < 2; generation++) {
      wiring.launchTools.noteLaunched?.({
        sessionId,
        provider: attempt.identity.agent,
        location: attempt.launch.location,
        botLaunchSeed: attempt.botLaunchSeed
      })
      expect(wiring.launchTools.outdated(sessionId)).toBe(false)
      expect(await wiring.launchTools.changed(sessionId)).toBe(false)
      expect(await refreshDue(sessionId, `turn-${generation}`)).toBe('not-due')
      expect([...((await wiring.launchTools.hostChanges?.(sessionId)) ?? new Map())]).toEqual([])
    }

    // 2. Mid-startup edit (high -> low) after attempt capture MUST NOT be masked at publish time.
    bot = { ...bot, launch: { options: { effort: 'low' } } }
    wiring.launchTools.noteLaunched?.({
      sessionId,
      provider: attempt.identity.agent,
      location: attempt.launch.location,
      botLaunchSeed: attempt.botLaunchSeed
    })
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)
    expect(await refreshDue(sessionId, 'turn-after-mid-edit')).toBe('due')

    // 3. Stale record (still effort:'high') captured when bot is already effort:'low' still reports drift.
    const staleCaptured = wiring.launchTools.captureBotLaunchSeed?.(record, record.options)
    expect(staleCaptured).toEqual({ effort: 'high' })
    wiring.launchTools.noteLaunched?.({
      sessionId,
      provider: 'claude',
      location: record.location,
      botLaunchSeed: staleCaptured
    })
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)

    // 4. Publishing a new attempt actually launched with effort:'low' clears drift cleanly.
    const updatedRecord = { ...record, options: { model: 'claude-sonnet-4-6', effort: 'low' } }
    const nextCaptured = wiring.launchTools.captureBotLaunchSeed?.(
      updatedRecord,
      updatedRecord.options
    )
    expect(nextCaptured).toEqual({ effort: 'low' })
    wiring.launchTools.noteLaunched?.({
      sessionId,
      provider: 'claude',
      location: updatedRecord.location,
      botLaunchSeed: nextCaptured
    })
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
    //    MUST NOT overwrite the warm A snapshot with B.
    failNextAcquire = true
    const failedTurn = current.send('Turn 2 hits failed acquire')
    await failedTurn.result
    await eventually(() => {
      expect(failNextAcquire).toBe(false)
      expect(current.store.getRecord(HOST_TEST_SESSION)?.lease.claimStatus).toBe('released')
    })
    expect(prepareLaunchSpy).toHaveBeenCalledTimes(1)
    expect(wiring.launchTools.outdated(HOST_TEST_SESSION)).toBe(true)
    expect(await wiring.launchTools.changed(HOST_TEST_SESSION)).toBe(true)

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

    wiring.launchTools.noteLaunched?.({
      sessionId,
      provider: 'claude',
      location,
      botLaunchSeed: { fastMode: 'true' }
    })
    expect(wiring.launchTools.outdated(sessionId)).toBe(false)
    expect(await wiring.launchTools.changed(sessionId)).toBe(false)

    // Explicit Fast off normalizes to an empty seed, yet it is still a bot-owned change and must retire.
    bot = { ...bot, launch: { options: { fastMode: 'false' } } }
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)
    expect(await refreshDue(sessionId, 'fast-off')).toBe('due')

    // The next child publishes with Fast off: the snapshot is the empty bot-owned seed and stays warm.
    wiring.launchTools.noteLaunched?.({
      sessionId,
      provider: 'claude',
      location,
      botLaunchSeed: {}
    })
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
      wiring.launchTools.noteLaunched?.({
        sessionId,
        provider: 'claude',
        location,
        botLaunchSeed: {}
      })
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
    const captured = wiring.launchTools.captureBotLaunchSeed?.(record, record.options)
    expect(captured).toEqual({ fastMode: 'true' })

    wiring.launchTools.noteLaunched?.({
      sessionId,
      provider: 'claude',
      location,
      botLaunchSeed: captured
    })
    expect(wiring.launchTools.outdated(sessionId)).toBe(true)
    expect(await wiring.launchTools.changed(sessionId)).toBe(true)
    expect(await refreshDue(sessionId, 'capture-fast-on')).toBe('due')
  })
})
