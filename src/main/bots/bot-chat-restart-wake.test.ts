import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StructuredAgentSessionLaunchContinuationOnce } from '../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import type { StructuredAgentSessionLaunchContinuation } from '../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { closeFinishedThenWakeBotChats, wakeRestartHeldBotChats } from './bot-chat-restart-wake'

const gate = vi.hoisted(() => {
  const published: ((sessionId: string) => boolean)[] = []
  return { published }
})
const facts = vi.hoisted(() => ({ paused: false, ownChat: true, homeBot: true }))

vi.mock('../runtime/orchestration/mailbox/structured-pointer/restored-mail-admission', () => ({
  allowBotChatRestartWake: (outsideCut: (sessionId: string) => boolean) =>
    gate.published.push(outsideCut)
}))
vi.mock('./bot-session-tabs', () => ({
  botOfSession: () => (facts.homeBot ? { id: 'bot-1', paused: facts.paused } : null)
}))
vi.mock('./bot-own-chat', () => ({ isBotOwnChat: () => facts.ownChat }))
vi.mock('../runtime/orchestration/addressing/session-lineage/structured-session-lineage', () => ({
  readAgentSessionRecordStore: () => ({ getRecord: () => ({}) })
}))

beforeEach(() => {
  gate.published = []
  Object.assign(facts, { paused: false, ownChat: true, homeBot: true })
})
afterEach(() => {
  vi.restoreAllMocks()
})

function runtimeAfter(
  continued: Promise<StructuredAgentSessionLaunchContinuation>,
  enabled = () => true
) {
  const redriveRestoredStructuredMail = vi.fn()
  return {
    runtime: {
      bots: { list: () => [], enabled },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isBotOwnChat is mocked and never reads the database.
      getOrchestrationDb: () => ({}) as never,
      structuredAgentSessionLaunchContinuation: { continued },
      redriveRestoredStructuredMail
    },
    redriveRestoredStructuredMail
  }
}

const settled = (
  fields: Partial<StructuredAgentSessionLaunchContinuation> = {}
): StructuredAgentSessionLaunchContinuation => ({
  continued: new Set(),
  cutByLastRun: new Set(),
  automatic: false,
  ...fields
})

async function published(continued: Promise<StructuredAgentSessionLaunchContinuation>) {
  const { runtime, redriveRestoredStructuredMail } = runtimeAfter(continued)
  wakeRestartHeldBotChats(runtime)
  await new Promise((resolve) => setImmediate(resolve))
  return { outsideCut: gate.published[0], redriveRestoredStructuredMail }
}

it('wakes only bot chats the last run did not cut, and offers their mail again', async () => {
  const { outsideCut, redriveRestoredStructuredMail } = await published(
    Promise.resolve(
      settled({
        cutByLastRun: new Set(['cut-by-quit']),
        continued: new Set(['continued']),
        goneCut: Promise.resolve(new Set(['gone']))
      })
    )
  )
  expect(outsideCut?.('uncut')).toBe(true)
  expect(['cut-by-quit', 'continued', 'gone'].map((id) => outsideCut?.(id))).toEqual([
    false,
    false,
    false
  ])
  expect(redriveRestoredStructuredMail).toHaveBeenCalledWith(outsideCut)
})

it('wakes nothing when the continuation failed or never ran, but does once it ran', async () => {
  const failed = await published(Promise.resolve(settled({ cutUnknown: true })))
  expect(failed.outsideCut).toBeUndefined()
  expect(failed.redriveRestoredStructuredMail).not.toHaveBeenCalled()

  // A failed restoration leaves `continued` waiting for its retry: nothing is published meanwhile.
  const retry = Promise.withResolvers<StructuredAgentSessionLaunchContinuation>()
  const waiting = await published(retry.promise)
  expect(waiting.outsideCut).toBeUndefined()
  retry.resolve(settled())
  await vi.waitFor(() => expect(gate.published).toHaveLength(1))
  expect(gate.published[0]?.('uncut')).toBe(true)
})

it('marks a continuation that threw, had no host, or could not read the last run as not knowing the cut', async () => {
  const threw = new StructuredAgentSessionLaunchContinuationOnce()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  threw.start(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every read of these deps throws, as a failing continuation does.
    new Proxy({} as never, {
      get: () => {
        throw new Error('continuation failed')
      }
    })
  )
  expect((await threw.continued).cutUnknown).toBe(true)

  const noHost = new StructuredAgentSessionLaunchContinuationOnce()
  noHost.start(undefined)
  expect((await noHost.continued).cutUnknown).toBe(true)

  const ranCutUnknown = async (since: number | null | undefined, offersLaterUnreadable = false) => {
    let reads = 0
    const ran = new StructuredAgentSessionLaunchContinuationOnce()
    ran.start({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a restart resume with nothing to offer; only these methods are called.
      restartResume: {
        adoptCrashCuts: async () => [],
        continueAfterRestart: async () => ({ resumed: [] }),
        passOverAutomatic: async () => {},
        list: async () => {
          if (offersLaterUnreadable && reads++ > 0) {
            throw new Error('offers unreadable')
          }
          return []
        },
        listFailures: async () => []
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a store holding no chats; only these methods are called.
      store: { listHeldSessionIds: () => [], replacedRuntime: () => null } as never,
      startedAt: 0,
      previousRunStartedAt: async () => since,
      resumeWorkOnRestart: () => false
    })
    return (await ran.continued).cutUnknown
  }
  // No earlier run, or a known one: the cut is known.
  expect(await ranCutUnknown(undefined)).toBeUndefined()
  expect(await ranCutUnknown(1_000)).toBeUndefined()
  // An unreadable runtime record, or restart offers that cannot be read: it is not.
  expect(await ranCutUnknown(null)).toBe(true)
  expect(await ranCutUnknown(1_000, true)).toBe(true)
})

it('wakes no chat of a paused bot, with bots off, outside a bot home, or a worker in its home', async () => {
  const { outsideCut } = await published(Promise.resolve(settled()))
  expect(outsideCut?.('chat')).toBe(true)
  facts.paused = true
  expect(outsideCut?.('chat')).toBe(false)
  facts.paused = false
  facts.homeBot = false
  expect(outsideCut?.('chat')).toBe(false)
  facts.homeBot = true
  facts.ownChat = false
  expect(outsideCut?.('chat')).toBe(false)
  facts.ownChat = true

  let enabled = true
  const { runtime } = runtimeAfter(Promise.resolve(settled()), () => enabled)
  wakeRestartHeldBotChats(runtime)
  await vi.waitFor(() => expect(gate.published).toHaveLength(2))
  expect(gate.published[1]?.('chat')).toBe(true)
  enabled = false
  expect(gate.published[1]?.('chat')).toBe(false)
})

it('returns at host start without waiting for the continuation, so startup cannot wait on itself', () => {
  const never = new Promise<StructuredAgentSessionLaunchContinuation>(() => {})
  const { runtime, redriveRestoredStructuredMail } = runtimeAfter(never)
  expect(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with no chat host the close pass reads nothing else of the runtime.
    closeFinishedThenWakeBotChats({ ...runtime, teammateChatTabSessionIds: () => [] } as never)
  ).toBeUndefined()
  expect(redriveRestoredStructuredMail).not.toHaveBeenCalled()
  expect(gate.published).toEqual([])
})
