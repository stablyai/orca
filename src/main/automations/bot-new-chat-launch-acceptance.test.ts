// A run in a new chat counts as taken once that chat's opening message can be delivered, on the real chat host.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../shared/automations/history/automation-run'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { runtimeBotAutomationSessions } from '../bots/bot-automation-sessions'
import type { BotRunSend } from '../bots/bot-run-turn-watch'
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
import { createBotAutomationDispatcher, type BotRunResults } from './bot-automation-launch'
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

    intent.release()
    await vi.waitFor(() => expect(disposed).toHaveBeenCalled())

    expect(create).toHaveBeenCalledTimes(1)
    expect(await create.mock.results[0]?.value).toMatchObject({
      value: { firstMessage: { dispatchState: 'rejected' } }
    })
    expect(rig.adapter.dispatch).not.toHaveBeenCalled()
    expect(watched).toEqual([])
  })
})
