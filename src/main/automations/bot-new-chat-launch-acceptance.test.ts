// A run in a new chat counts as taken once that chat's opening message can be delivered, on the real chat host.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../shared/automations/history/automation-run'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { runtimeBotAutomationSessions } from '../bots/bot-automation-sessions'
import { watchBotTurnEnds, type BotRunSend } from '../bots/bot-run-turn-watch'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  type RestTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { hold } from './automation-launch.test-fixture'
import {
  createBotAutomationDispatcher,
  type BotAutomationSessions,
  type BotRunResults
} from './bot-automation-launch'
import { dispatchStep } from './dispatch/automation-launch-steps'
import { runAutomationLaunch } from './dispatch/automation-launch-runner'

const bot = makeTestBot({ agent: 'codex' })
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a new-chat launch reads only these
const automation = {
  id: 'a-1',
  name: 'Morning check',
  prompt: 'Check the build.',
  workspaceId: 'w1',
  bot: { botId: bot.id, runsIn: 'new', resultsTo: 'chat' }
} as Automation
const PAST_LIMIT_MS = dispatchStep(automation, true).limitMs + 1_000

let rig: RestTestRig

/** Launches a new-chat run; `intent` holds the chat's creation before its opening message. */
function launchNewChat(intent: Promise<unknown>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a bot conversation's start reads only these
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    requireStore: () => ({ getSettings: () => ({}) }),
    getOrchestrationDb: () => ({ recordBotConversationActsFor: () => {} }),
    resolveStructuredAgentSessionCreateIntent: async ({
      envelope
    }: {
      envelope: { sessionId: string }
    }) => {
      await intent
      return {
        envelope,
        location: HOST_TEST_LOCATION,
        provider: 'codex',
        agent: 'codex',
        accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
        runtimeKind: 'native'
      }
    }
  } as unknown as OrcaRuntimeService
  const watched: BotRunSend[] = []
  const disposed = vi.fn()
  const deliver = vi.fn<BotRunResults['deliver']>(async () => ({ status: 'completed' }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a new-chat launch reads only these
  let run = {
    id: 'r-1',
    trigger: 'manual',
    title: 'Morning check',
    createdAt: HOST_TEST_NOW,
    status: 'dispatching'
  } as AutomationRun
  const save = async ({
    status,
    error,
    errorCode,
    chatSessionId
  }: Omit<AutomationDispatchResult, 'runId'>) =>
    (run = {
      ...run,
      status,
      error: error ?? null,
      errorCode: errorCode ?? undefined,
      chatSessionId: chatSessionId ?? run.chatSessionId
    })
  const launched = runAutomationLaunch({
    automation,
    run,
    target: { ok: true, cwd: '/', bot, workspaceId: 'w1', runsIn: 'new' },
    dispatcher: createBotAutomationDispatcher(runtimeBotAutomationSessions(runtime), {
      watch: async () => ({
        next: async (send) => {
          watched.push(send)
          return { outcome: 'success', message: 'Done' }
        },
        dispose: disposed
      }),
      deliver,
      couldNotStart: () => {}
    }),
    transition: (result) =>
      run.status === 'dispatching'
        ? { applied: true, run: save(result) }
        : { applied: false, run: Promise.resolve(run) },
    runPrecheck: async () => null,
    markDispatchResult: save,
    watchRun: () => {},
    isDispatching: () => run.status === 'dispatching',
    trackCompletion: () => () => {}
  })
  return { launched, current: () => run, watched, disposed, deliver }
}

describe('a run in a new chat, at its launch limit', () => {
  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'],
      now: HOST_TEST_NOW
    })
    // No idle sweep: skipping past the limit would run thousands of them.
    rig = await createRestTestRig({ idleSweep: { intervalMs: 2 * PAST_LIMIT_MS } })
    setStructuredAgentSessionHost(rig.host)
  })

  afterEach(async () => {
    vi.useRealTimers()
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })

  it('is taken once its opening message was, though hiding its tab outlives the limit', async () => {
    const hideTab = vi
      .spyOn(rig.host, 'setSessionTabVisibility')
      .mockReturnValue(new Promise(() => {}))
    const { launched, current, watched, disposed, deliver } = launchNewChat(Promise.resolve())
    await vi.waitFor(() => expect(hideTab).toHaveBeenCalled())
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(1))
    expect(current().status).toBe('dispatching')

    await vi.advanceTimersByTimeAsync(PAST_LIMIT_MS)
    const atLimit = await launched

    expect(atLimit).toMatchObject({ status: 'dispatched', error: null })
    await vi.waitFor(() => expect(current().status).toBe('completed'))
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(disposed).not.toHaveBeenCalled()
    // The watch follows the message the chat really holds.
    const [send] = watched
    expect(atLimit.chatSessionId).toBe(send?.sessionId)
    const reads = await rig.host.journalReads(send!.sessionId)
    expect(await reads.submission(send!.clientMessageId)).toMatchObject({
      payloadFingerprint: send!.fingerprint
    })
  })

  it('fails and never reaches the agent when the limit runs out before its opening message', async () => {
    const intent = hold(undefined)
    const create = vi.spyOn(rig.host, 'create')
    const { launched, watched, disposed } = launchNewChat(intent.held)
    await vi.advanceTimersByTimeAsync(PAST_LIMIT_MS)
    expect(await launched).toMatchObject({
      status: 'dispatch_failed',
      errorCode: 'chatDidNotTakeRun'
    })

    expect(disposed).toHaveBeenCalled()

    intent.release()
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(await create.mock.results[0]?.value).toMatchObject({
      value: { firstMessage: { dispatchState: 'rejected' } }
    })
    expect(rig.adapter.dispatch).not.toHaveBeenCalled()
    expect(watched).toEqual([])
  })
})

describe('the turn watch of a run that never launches', () => {
  const thread = { source: 'slack' as const, externalId: 'T1:C1:1.1' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a thread run reads only these
  const threadRun = {
    id: 'r-1',
    trigger: 'event',
    title: 'Morning check',
    createdAt: HOST_TEST_NOW,
    status: 'dispatching',
    event: {
      triggerId: 'tr-1',
      source: 'slack',
      event: 'message',
      key: 'k',
      occurredAt: 1,
      conversation: thread,
      threadOwner: { conversation: thread, actsFor: null }
    }
  } as AutomationRun
  const threadAutomation: Automation = {
    ...automation,
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'thread' }
  }
  const stalled = () => new Promise<never>(() => {})
  const ownerChat = async () => ({ worktreeId: 'w1', sessionId: 'owner', agent: 'codex' as const })

  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'],
      now: HOST_TEST_NOW
    })
    rig = await createRestTestRig({ idleSweep: { intervalMs: 2 * PAST_LIMIT_MS } })
  })

  afterEach(async () => {
    vi.useRealTimers()
    await rig.dispose()
  })

  type Case = {
    ownerChat: () => Promise<Awaited<ReturnType<typeof ownerChat>>>
    sendToSession: BotAutomationSessions['sendToSession']
    cancelled?: true
    removed?: true
  }
  const accepting: Case['sendToSession'] = (_bot, sessionId, _text, run) => {
    run?.admitted?.({ sessionId, clientMessageId: 'm-1', fingerprint: 'f' })
    return stalled()
  }
  it.each<[string, Case]>([
    [
      'its thread lookup is rejected',
      { ownerChat: () => Promise.reject(new Error('no host')), sendToSession: stalled }
    ],
    ['its thread lookup stalls', { ownerChat: stalled, sendToSession: stalled }],
    ['its send stalls', { ownerChat, sendToSession: stalled }],
    [
      'it is cancelled while a send its chat took stalls',
      { ownerChat, sendToSession: accepting, cancelled: true }
    ],
    [
      'its automation is removed while a send its chat took stalls',
      { ownerChat, sendToSession: accepting, removed: true }
    ]
  ])('leaves no listener on the chat host when %s', async (_name, stop) => {
    const listeners = new Set<string>()
    const subscribe = rig.host.subscribeTurnCompletions
    vi.spyOn(rig.host, 'subscribeTurnCompletions').mockImplementation((subscriber) => {
      listeners.add(subscriber.id)
      const unsubscribe = subscribe(subscriber)
      return () => {
        listeners.delete(subscriber.id)
        unsubscribe()
      }
    })
    let ended = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a run in its thread's chat calls only sendToSession and homeOf
    const sessions = {
      sendToSession: stop.sendToSession,
      homeOf: () => 'owner'
    } as unknown as BotAutomationSessions
    const launched = runAutomationLaunch({
      automation: threadAutomation,
      run: threadRun,
      target: { ok: true, cwd: '/', bot, workspaceId: 'w1', runsIn: 'new' },
      dispatcher: createBotAutomationDispatcher(
        sessions,
        {
          watch: async () => watchBotTurnEnds(rig.host),
          deliver: async () => ({ status: 'completed' }),
          couldNotStart: () => {}
        },
        { adopt: () => false, ownerChat: stop.ownerChat }
      ),
      transition: ({ status }) => {
        if (ended && stop.removed) {
          throw new Error('removed')
        }
        return { applied: !ended, run: Promise.resolve({ ...threadRun, status }) }
      },
      runPrecheck: async () => null,
      markDispatchResult: async () => threadRun,
      watchRun: () => {},
      isDispatching: () => !ended,
      trackCompletion: () => () => {}
    }).catch(() => null)
    await vi.advanceTimersByTimeAsync(0)
    ended = Boolean(stop.cancelled || stop.removed)
    await vi.advanceTimersByTimeAsync(PAST_LIMIT_MS)
    await launched

    expect([...listeners]).toEqual([])
  })
})
