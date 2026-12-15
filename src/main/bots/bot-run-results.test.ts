import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { normalizeLoadedAutomationRuns } from '../persistence/loading-store/profile-loading/normalize-loaded-state-collections'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import type { OwnerNotice } from '../runtime/push/notifications/runtime-mobile-notification-controller'
import type { AutomationResultNote } from '../../shared/bots/bot-automation-result-note'
import { makeTestBot } from './bot.test-fixture'
import {
  createBotAutomationDispatcher,
  type BotAutomationSessions
} from '../automations/bot-automation-launch'
import { createAutomationLaunchGate } from '../automations/launch/automation-launch-gate'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'
import { isBotHomeReplaced } from './bot-chat-replacement'
import { botChatSessions, type BotChatHost } from './bot-chat-session'

const NOTICE =
  "This run's message was answered together with another message, so its result wasn't posted."

const BOT = makeTestBot({ name: 'Ada', chatSessionId: 'owner-home' })

function harness(overrides?: Partial<BotRunDeliveryDependencies>) {
  const notices: OwnerNotice[] = []
  const notes: AutomationResultNote[] = []
  const runNotes: string[] = []
  const deps: BotRunDeliveryDependencies = {
    sendToChat: async () => {},
    noteToChat: async (_bot, _home, note) => {
      notes.push(note)
    },
    homeOf: () => 'owner',
    postAsBot: async () => ({ ok: true, value: {} }),
    cloudSignedOut: () => false,
    noteToRun: async (_sessionId, _noteId, text) => {
      runNotes.push(text)
    },
    replyInThread: async () => ({ ok: true, value: {} }),
    turnForOf: async () => 'owner',
    notify: (notice) => {
      notices.push(notice)
    },
    ...overrides
  }
  return { deps, notices, notes, runNotes }
}

function makeResult(overrides?: {
  automation?: Partial<BotRunResult['automation']>
  run?: Partial<BotRunResult['run']>
  target?: Partial<BotRunResult['target']>
  ended?: BotRunResult['ended']
}): BotRunResult {
  return {
    automation: {
      id: 'auto-1',
      name: 'Morning check',
      dtstart: 1,
      bot: { botId: BOT.id, runsIn: 'new', resultsTo: { channel: 'C123' } },
      ...overrides?.automation
    },
    run: { id: 'run-1', trigger: 'scheduled', ...overrides?.run },
    bot: BOT,
    target: {
      runsIn: 'new',
      resultsTo: { channel: 'C123' },
      letBotReact: false,
      ...overrides?.target
    },
    sessionId: 'orca_session_id:run-session-1',
    ended: overrides?.ended ?? { outcome: 'success', message: 'All green.' }
  }
}

describe('a run answered together with another message', () => {
  it('completes: its prompt was handled in the turn that answered it', async () => {
    const completion = await deliverBotRunResult(
      {} as BotRunDeliveryDependencies,
      {
        ended: { unavailable: 'shared' }
      } as BotRunResult
    )
    expect(completion).toEqual({ status: 'completed', outputSnapshot: null, error: NOTICE })
  })

  it('reads as completed when an older build stored it as failed', () => {
    const run = {
      id: 'r1',
      automationId: 'a1',
      runNumber: 25,
      status: 'dispatch_failed',
      error: NOTICE,
      createdAt: 1,
      scheduledFor: 1
    } as AutomationRun
    const other = { ...run, id: 'r2', runNumber: 26, error: 'Could not start.' }
    let saved = false
    const runs = normalizeLoadedAutomationRuns(
      { automationRuns: [run, other] } as PersistedState,
      () => (saved = true)
    )
    expect(runs.map((r) => r.status)).toEqual(['completed', 'dispatch_failed'])
    expect(saved).toBe(true)
  })
})

describe('deliverBotRunResult status table', () => {
  type Case = {
    name: string
    result: BotRunResult
    deps?: Partial<BotRunDeliveryDependencies>
    status: 'completed' | 'dispatch_failed'
    alert: boolean
    homeNote: 'couldNotFinish' | 'finished' | null
    errorMatch?: RegExp
  }

  const cases: Case[] = [
    {
      name: 'empty reply to Slack channel',
      result: makeResult({ ended: { outcome: 'success', message: '   ' } }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /no message to deliver/
    },
    {
      name: 'empty reply to Linear issue',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: { linearIssue: 'STA-1' }, letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish'
    },
    {
      name: 'empty reply to thread',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: 'thread', letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish'
    },
    {
      name: 'empty reply to Chat from new conversation',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: 'chat', letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish'
    },
    {
      name: 'postFailed on channel',
      result: makeResult(),
      deps: {
        postAsBot: async () => ({ ok: false, status: 500, error: 'boom', retryAfterMs: null })
      },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /couldn't be posted/
    },
    {
      name: 'cloudOff on channel',
      result: makeResult(),
      deps: { postAsBot: () => null },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /Orca Cloud isn't connected/
    },
    {
      name: 'signedOut on channel',
      result: makeResult(),
      deps: { cloudSignedOut: () => true },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /Not posted to Slack/
    },
    {
      name: 'chatFailed when sending to Chat',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: 'chat', letBotReact: true }
      }),
      deps: {
        sendToChat: async () => {
          throw new Error('chat down')
        }
      },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /couldn't be sent to the bot's Chat/
    },
    {
      name: 'noteToChat failed when leaving finished note',
      result: makeResult({
        target: { runsIn: 'new', resultsTo: 'chat', letBotReact: false }
      }),
      deps: {
        noteToChat: async () => {
          throw new Error('journal down')
        }
      },
      status: 'dispatch_failed',
      alert: true,
      homeNote: null,
      errorMatch: /couldn't be added to the bot's Chat/
    },
    {
      name: 'notInThread when event run missed its thread',
      result: makeResult({
        automation: { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'thread' } },
        run: { id: 'run-1', trigger: 'event' },
        target: { runsIn: 'new', resultsTo: 'none', letBotReact: false }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /didn't link this event to a thread/
    },
    {
      name: 'postFailed on threadPost',
      result: makeResult({
        target: {
          runsIn: 'new',
          resultsTo: 'thread',
          letBotReact: false,
          threadPost: { source: 'slack', externalId: 'T1' }
        }
      }),
      deps: {
        replyInThread: async () => ({ ok: false, status: 503, error: 'down', retryAfterMs: null })
      },
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /couldn't be posted/
    },
    {
      name: 'backgroundTimedOut',
      result: makeResult({
        ended: { outcome: 'success', message: 'Still working...', backgroundTimedOut: true }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: 'couldNotFinish',
      errorMatch: /Background work did not finish within 30 minutes/
    },
    {
      name: 'non-delivery in runsIn chat alerts without Home Chat note',
      result: makeResult({
        target: { runsIn: 'chat', resultsTo: { channel: 'C123' }, letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'dispatch_failed',
      alert: true,
      homeNote: null
    },
    {
      name: 'quiet marker (NO_REPLY) completes silently',
      result: makeResult({ ended: { outcome: 'success', message: 'NO_REPLY' } }),
      status: 'completed',
      alert: false,
      homeNote: null
    },
    {
      name: 'resultsTo none with empty reply completes silently',
      result: makeResult({
        automation: { bot: { botId: BOT.id, runsIn: 'new', resultsTo: 'none' } },
        target: { runsIn: 'new', resultsTo: 'none', letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'completed',
      alert: false,
      homeNote: null
    },
    {
      name: 'runsIn chat with resultsTo chat and empty reply completes silently',
      result: makeResult({
        target: { runsIn: 'chat', resultsTo: 'chat', letBotReact: false },
        ended: { outcome: 'success', message: '' }
      }),
      status: 'completed',
      alert: false,
      homeNote: null
    }
  ]

  it.each(cases)(
    '$name',
    async ({ result, deps: depOverrides, status, alert, homeNote, errorMatch }) => {
      const h = harness(depOverrides)
      const completion = await deliverBotRunResult(h.deps, result)
      expect(completion.status).toBe(status)
      if (errorMatch) {
        expect(completion.error).toMatch(errorMatch)
      }
      if (alert) {
        expect(h.notices).toHaveLength(1)
        expect(h.notices[0]).toMatchObject({
          title: "Ada couldn't finish",
          body: '"Morning check" couldn\'t deliver its result.'
        })
        expect(h.notices[0]?.phone).toBeUndefined()
      } else {
        expect(h.notices).toHaveLength(0)
      }
      if (homeNote) {
        expect(h.notes).toHaveLength(1)
        expect(h.notes[0]?.outcome).toBe(homeNote)
      } else {
        expect(h.notes).toHaveLength(0)
      }
    }
  )

  it('reconciles a released run session as failed when delivery fails despite a successful turn', async () => {
    const released: ({ succeeded: boolean } | undefined)[] = []
    const send = { sessionId: 's-1', clientMessageId: 'm-1', fingerprint: 'f' }
    const sessions: BotAutomationSessions = {
      startConversation: async () => send,
      sendToBotChat: async () => send,
      sendToSession: async () => send,
      release: async (_sessionId, reconcile) => {
        released.push(reconcile ? { succeeded: reconcile.succeeded } : undefined)
      },
      sendToChat: async () => send,
      homeOf: () => 'owner'
    }
    const h = harness({ cloudSignedOut: () => true })
    const dispatch = createBotAutomationDispatcher(sessions, {
      watch: async () => ({
        next: async () => ({ outcome: 'success', message: 'Report ready.' }),
        dispose: () => {}
      }),
      deliver: (result) => deliverBotRunResult(h.deps, result),
      couldNotStart: () => {}
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBotAutomationDispatcher reads only these automation fields.
    const automation = {
      id: 'auto-1',
      name: 'Morning check',
      prompt: 'Check status.',
      enabled: true,
      dtstart: 1,
      bot: { botId: BOT.id, runsIn: 'new', resultsTo: { channel: 'C123' } }
    } as Automation
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBotAutomationDispatcher reads only these run fields.
    const run = {
      id: 'run-1',
      trigger: 'scheduled',
      title: 'Morning check',
      scheduledFor: 100
    } as AutomationRun
    const launched = await dispatch({
      automation,
      run,
      target: { ok: true, cwd: '/', bot: BOT, workspaceId: 'w1', runsIn: 'new' },
      gate: createAutomationLaunchGate(() => true)
    })
    const completion = await launched.completion
    expect(completion?.status).toBe('dispatch_failed')
    expect(released).toEqual([{ succeeded: false }])
  })

  it('completes a Home Chat run whose turn became unread because a new Home Chat replaced it', async () => {
    const h = harness({ homeReplaced: async () => true })
    const completion = await deliverBotRunResult(
      h.deps,
      makeResult({
        automation: { bot: { botId: BOT.id, runsIn: 'chat', resultsTo: 'chat' } },
        target: { runsIn: 'chat', resultsTo: 'chat', letBotReact: false },
        ended: { unavailable: 'unread' }
      })
    )
    expect(completion).toEqual({ status: 'completed', outputSnapshot: null })
    expect(h.notices).toHaveLength(0)
    expect(h.notes).toHaveLength(0)
  })

  it('completes with a replacement note when a replaced Home Chat run had an external resultsTo target', async () => {
    const h = harness({ homeReplaced: async () => true })
    const completion = await deliverBotRunResult(
      h.deps,
      makeResult({
        automation: { bot: { botId: BOT.id, runsIn: 'chat', resultsTo: { channel: 'C123' } } },
        target: { runsIn: 'chat', resultsTo: { channel: 'C123' }, letBotReact: false },
        ended: { unavailable: 'unread' }
      })
    )
    expect(completion).toEqual({
      status: 'completed',
      outputSnapshot: null,
      error: "This run's Home Chat was replaced by a new Home Chat, so no result was sent."
    })
  })

  it('keeps unread as dispatch_failed when the Home Chat was not replaced or the run targeted a side chat', async () => {
    const notReplaced = await deliverBotRunResult(
      harness({ homeReplaced: async () => false }).deps,
      makeResult({
        automation: { bot: { botId: BOT.id, runsIn: 'chat', resultsTo: 'chat' } },
        target: { runsIn: 'chat', resultsTo: 'chat', letBotReact: false },
        ended: { unavailable: 'unread' }
      })
    )
    expect(notReplaced.status).toBe('dispatch_failed')

    let called = false
    const sideChat = await deliverBotRunResult(
      harness({
        homeReplaced: async () => {
          called = true
          return true
        }
      }).deps,
      {
        ...makeResult({
          automation: {
            bot: {
              botId: BOT.id,
              runsIn: 'chat',
              resultsTo: 'chat',
              chat: { sessionId: 'side-chat' }
            }
          },
          target: { runsIn: 'chat', resultsTo: 'chat', letBotReact: false },
          ended: { unavailable: 'unread' }
        }),
        sessionId: 'side-chat'
      }
    )
    expect(sideChat.status).toBe('dispatch_failed')
    expect(called).toBe(false)
  })

  it('waits for an in-flight Home Chat reset before reporting isBotHomeReplaced', async () => {
    let currentBot = makeTestBot({ id: 'bot-reset-race', name: 'Ada', chatSessionId: 'home-old' })
    let finishCreate!: () => void
    const createStarted = new Promise<void>((resolve) => {
      finishCreate = resolve
    })
    let allowCreate!: () => void
    const createGate = new Promise<void>((resolve) => {
      allowCreate = resolve
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reset only reads these host members in this test.
    const host = {
      deps: {
        store: {
          getConversation: (id: string) =>
            id === 'home-old' ? { id, location: { workspaceId: 'w1' } } : undefined,
          listConversations: () => [],
          lineageRevision: () => 0,
          isSessionTabVisible: () => true
        }
      },
      isSessionTabVisible: () => true,
      setUserConversationName: async () => {},
      setSessionTabVisibility: async () => {},
      conversation: () => ({ listQueuedMessages: () => [] })
    } as unknown as BotChatHost
    const listBots = () => [currentBot]
    const chats = botChatSessions({
      bots: {
        list: listBots,
        setHome: async (_botId, _of, next) => {
          currentBot = { ...currentBot, chatSessionId: next.sessionId }
          return currentBot
        }
      },
      host: async () => host,
      createChat: async () => {
        finishCreate()
        await createGate
      },
      showTab: async () => {},
      closeChat: async () => ({ stopped: true }),
      dropUnreadMail: async () => {}
    })

    const resetPromise = chats.reset(currentBot.id, 'owner')
    await createStarted
    const replacedPromise = isBotHomeReplaced(listBots, currentBot.id, 'owner', 'home-old')
    allowCreate()
    const nextHome = await resetPromise

    expect(await replacedPromise).toBe(true)
    expect(nextHome).not.toBe('home-old')
    expect(await isBotHomeReplaced(listBots, currentBot.id, 'owner', nextHome)).toBe(false)
  })
})
