import { supportedBotLaunchKeys } from './bot-start-options'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { makeTestBot } from './bot.test-fixture'
import {
  botHomeExecutionLocation,
  createBotLaunchReconciler,
  propagateBotLaunchOptionsToWorkspace,
  reconcileBotSessionLaunchOptions
} from './bot-launch-reconcile'
import { claudeProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { openTestAgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import {
  HOST_TEST_NOW,
  hostTestOperationId,
  resetHostTestOperationIds
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { closeTestJournalHostDatabase } from '../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'

describe('durable bot launch reconciliation', () => {
  const roots: string[] = []

  afterEach(async () => {
    while (roots.length > 0) {
      const dir = roots.pop()!
      await closeTestJournalHostDatabase(dir).catch(() => undefined)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves manual per-chat model overrides when same-revision enumeration resumes or duplicate rev writer lands in SQLite', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-bot-launch-'))
    roots.push(root)
    let store = await openTestAgentSessionRecordStore(root)
    const reconciler = createBotLaunchReconciler()
    let bot = makeTestBot({
      id: 'bot-same-rev',
      agent: 'claude',
      folderWorkspaceId: 'home-same-rev',
      launch: { model: 'claude-sonnet-4-5' },
      launchRevision: 3
    })
    const location = botHomeExecutionLocation(bot)
    const now = HOST_TEST_NOW
    resetHostTestOperationIds()
    const accountHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const

    // Seed a real proven SQLite session record at revision 2 (prior to rev 3) through reserveOwner -> proveOwner.
    async function seedProvenRecord(
      sessionId: string,
      options: Record<string, string>,
      botLaunchRevision: number,
      at: number,
      suffix: number
    ) {
      await store.reserveOwner({
        sessionId,
        location,
        provider: 'claude',
        accountHome,
        options,
        botLaunchRevision,
        expectedFence: null,
        spawnToken: `spawn-${sessionId}-${suffix}`,
        claimKeyId: 'claim-1',
        handoffOperationId: null,
        probe: { outcome: 'reservation-unused' },
        operation: {
          callerKey: 'client-1',
          operationId: hostTestOperationId(),
          fingerprint: `fp-${sessionId}-${suffix}`
        },
        now: at
      })
      await store.commitProcessIdentity({
        sessionId,
        fence: 1,
        process: {
          hostId: location.executionHostId,
          pid: 5000 + suffix,
          processStartTimeMs: at,
          spawnToken: `spawn-${sessionId}-${suffix}`
        },
        now: at
      })
      return store.proveOwner({
        sessionId,
        fence: 1,
        link: {
          linkId: `link-${sessionId}-${suffix}`,
          handle: claudeProviderHandle(`provider-${sessionId}-${suffix}`, null),
          origin: 'created',
          mintedAtFence: 1,
          observedAt: at
        },
        now: at
      })
    }

    await seedProvenRecord(
      'chat-manual',
      { model: 'claude-opus-4-6', personality: 'concise', permissionMode: 'auto' },
      2,
      now,
      1
    )
    expect(store.getRecord('chat-manual')?.botLaunchRevision).toBe(2)

    const reconcile = (sessionId: string) =>
      reconcileBotSessionLaunchOptions(
        {
          store,
          getBot: (id) => (id === bot.id ? bot : undefined),
          settings: () => null,
          reconciler
        },
        bot,
        sessionId
      )

    // 1. Start rev 3 workspace propagation and PAUSE enumeration mid-flight.
    let releaseEnum!: (ids: string[]) => void
    const enumPromise = new Promise<{ sessionIds: readonly string[] }>((resolve) => {
      releaseEnum = (ids) => resolve({ sessionIds: ids })
    })
    const propagation = propagateBotLaunchOptionsToWorkspace(
      {
        listWorkspaceStructuredSessions: () => enumPromise,
        openAgentSessionRecordStore: async () => store,
        getBot: (id) => (id === bot.id ? bot : undefined),
        settings: () => null,
        reconciler,
        now: () => now + 10
      },
      bot
    )

    // 2. While enumeration is paused, real lazy hook applies rev 3 -> sonnet-4-5, rev 3.
    const concurrentOption = store.replaceSessionOptions({
      sessionId: 'chat-manual',
      fence: 1,
      options: { model: 'claude-opus-4-6', personality: 'concise', interactionMode: 'plan' },
      now: now + 5
    })
    await Promise.all([concurrentOption, reconcile('chat-manual')])
    expect(store.getRecord('chat-manual')?.permissionMode).toBe('auto')
    expect(store.getRecord('chat-manual')?.options).toEqual({
      model: 'claude-sonnet-4-5',
      personality: 'concise',
      interactionMode: 'plan'
    })
    expect(store.getRecord('chat-manual')?.botLaunchRevision).toBe(3)

    // 3. User manually overrides this chat's model to Haiku at the SAME fence.
    await store.replaceSessionOptions({
      sessionId: 'chat-manual',
      fence: 1,
      options: { model: 'claude-haiku-4-5', personality: 'concise', interactionMode: 'plan' },
      now: now + 20
    })
    expect(store.getRecord('chat-manual')?.options).toEqual({
      model: 'claude-haiku-4-5',
      personality: 'concise',
      interactionMode: 'plan'
    })
    expect(store.getRecord('chat-manual')?.botLaunchRevision).toBe(3)

    // 4. Subsequent lazy hook at rev 3 MUST keep Haiku (idempotent no-op).
    await reconcile('chat-manual')
    expect(store.getRecord('chat-manual')?.options?.model).toBe('claude-haiku-4-5')

    // 5. Release paused rev 3 enumeration AND also submit a duplicate queued rev 3 SQLite writer.
    releaseEnum(['chat-manual'])
    const propResult = await propagation
    expect(propResult).toEqual({ pending: 0, superseded: false })
    await store.mergeBotLaunchOptions({
      sessionId: 'chat-manual',
      fence: 1,
      provider: 'claude',
      location,
      ownedKeys: supportedBotLaunchKeys('claude'),
      seed: { model: 'claude-sonnet-4-5' },
      botLaunchRevision: 3,
      now: now + 30
    })

    // Reopen SQLite from disk: manual Haiku override and personality are intact at rev 3.
    await closeTestJournalHostDatabase(root)
    store = await openTestAgentSessionRecordStore(root)
    expect(store.getRecord('chat-manual')?.options).toEqual({
      model: 'claude-haiku-4-5',
      personality: 'concise',
      interactionMode: 'plan'
    })
    expect(store.getRecord('chat-manual')?.botLaunchRevision).toBe(3)

    // 6. A brand-new bot session born at rev 3 via real reserveOwner -> proveOwner also preserves manual overrides against rev 3 lazy hooks.
    await seedProvenRecord('chat-born-rev3', { model: 'claude-sonnet-4-5' }, 3, now + 40, 2)
    expect(store.getRecord('chat-born-rev3')?.botLaunchRevision).toBe(3)
    await store.replaceSessionOptions({
      sessionId: 'chat-born-rev3',
      fence: 1,
      options: { model: 'claude-haiku-4-5' },
      now: now + 50
    })
    await reconcile('chat-born-rev3')
    expect(store.getRecord('chat-born-rev3')?.options?.model).toBe('claude-haiku-4-5')

    // 7. A NEW bot edit bumping rev 3 -> rev 4 DOES apply to both chats while preserving personality.
    bot = { ...bot, launch: { model: 'claude-opus-4-6' }, launchRevision: 4 }
    await reconcile('chat-manual')
    expect(store.getRecord('chat-manual')?.options).toEqual({
      model: 'claude-opus-4-6',
      personality: 'concise',
      interactionMode: 'plan'
    })
    expect(store.getRecord('chat-manual')?.botLaunchRevision).toBe(4)
    bot = { ...bot, launch: undefined, launchRevision: 5 }
    await reconcile('chat-born-rev3')
    await closeTestJournalHostDatabase(root)
    store = await openTestAgentSessionRecordStore(root)
    expect(store.getRecord('chat-born-rev3')?.botLaunchRevision).toBe(5)
    expect(store.getRecord('chat-born-rev3')?.options).toBeUndefined()
  })

  it('reclaims pending and completion tracking on bot deletion and superseded enumeration without resurrecting stale failures', async () => {
    const reconciler = createBotLaunchReconciler()
    let liveBot: Bot | undefined = makeTestBot({
      id: 'bot-del',
      agent: 'claude',
      folderWorkspaceId: 'home-del',
      launch: { model: 'claude-sonnet-4-5' },
      launchRevision: 1
    })

    // Case 1: bot deleted while rev 1 enumeration is in flight, then enumeration fails late.
    let rejectEnum!: (error: Error) => void
    const failingEnum = new Promise<{ sessionIds: readonly string[] }>((_resolve, reject) => {
      rejectEnum = reject
    })
    const propDeleted = propagateBotLaunchOptionsToWorkspace(
      {
        listWorkspaceStructuredSessions: () => failingEnum,
        openAgentSessionRecordStore: async () => {
          throw new Error('should not open store for deleted bot')
        },
        getBot: (id) => (liveBot && id === liveBot.id ? liveBot : undefined),
        settings: () => null,
        reconciler
      },
      liveBot
    )
    expect(reconciler.hasPending('bot-del')).toBe(true)
    expect(reconciler.trackedBotCount()).toBe(1)

    // Bot is deleted -> forgetBot reclaims tracking immediately.
    liveBot = undefined
    reconciler.forgetBot('bot-del')
    expect(reconciler.hasPending('bot-del')).toBe(false)
    expect(reconciler.trackedBotCount()).toBe(0)

    // Late enumeration failure arrives after deletion -> superseded & leaves ZERO tombstones.
    rejectEnum(new Error('late enumeration error'))
    expect(await propDeleted).toEqual({ pending: 0, superseded: true })
    expect(reconciler.hasPending('bot-del')).toBe(false)
    expect(reconciler.trackedBotCount()).toBe(0)

    // Case 2: bot switches to cleared launch (no seed) while rev 1 enumeration is in flight.
    let botCleared: Bot | undefined = makeTestBot({
      id: 'bot-clear',
      agent: 'claude',
      folderWorkspaceId: 'home-clear',
      launch: { model: 'claude-sonnet-4-5' },
      launchRevision: 1
    })
    let resolveEnum!: (res: { sessionIds: readonly string[] }) => void
    const slowEnum = new Promise<{ sessionIds: readonly string[] }>((resolve) => {
      resolveEnum = resolve
    })
    const propCleared = propagateBotLaunchOptionsToWorkspace(
      {
        listWorkspaceStructuredSessions: () => slowEnum,
        openAgentSessionRecordStore: async () => {
          throw new Error('should not open store after launch cleared')
        },
        getBot: (id) => (botCleared && id === botCleared.id ? botCleared : undefined),
        settings: () => null,
        reconciler
      },
      botCleared
    )
    botCleared = { ...botCleared, launch: undefined, launchRevision: 2 }
    resolveEnum({ sessionIds: ['s1', 's2'] })
    expect(await propCleared).toEqual({ pending: 0, superseded: true })
    expect(reconciler.hasPending('bot-clear')).toBe(false)
    // Late rev 1 markPendingSession cannot resurrect pending state.
    reconciler.markPendingSession('bot-clear', 1, 's1')
    expect(reconciler.hasPending('bot-clear')).toBe(false)
    reconciler.forgetBot('bot-clear')
    expect(reconciler.trackedBotCount()).toBe(0)
  })
})
