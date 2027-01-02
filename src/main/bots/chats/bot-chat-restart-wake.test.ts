import { NO_MOVING_BOTS } from '../move/no-moving-bots.test-fixture'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionLaunchContinuation } from '../../runtime/agent-session/lifecycle/structured-agent-session-launch-continuation'
import { wakeRestartHeldBotChats } from './bot-chat-restart-wake'

const gate = vi.hoisted(() => {
  const published: ((sessionId: string) => boolean)[] = []
  return { published }
})
const facts = vi.hoisted(() => ({ paused: false, ownChat: true, homeBot: true }))

vi.mock('../../runtime/orchestration/mailbox/structured-pointer/restored-mail-admission', () => ({
  allowBotChatRestartWake: (outsideCut: (sessionId: string) => boolean) =>
    gate.published.push(outsideCut)
}))
vi.mock('./bot-session-tabs', () => ({
  botOfSession: () => (facts.homeBot ? { id: 'bot-1', paused: facts.paused } : null)
}))
vi.mock('./bot-own-chat', () => ({ isBotOwnChat: () => facts.ownChat }))
vi.mock(
  '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  () => ({
    readAgentSessionRecordStore: () => ({ getRecord: () => ({}) })
  })
)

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
      parts: {
        bots: { records: { departures: NO_MOVING_BOTS, list: () => [], enabled } },
        orchestration: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isBotOwnChat is mocked and never reads the database.
          getOrchestrationDb: () => ({}) as never
        },
        chats: { structuredAgentSessionLaunchContinuation: { continued } },
        mail: { redriveRestoredStructuredMail }
      }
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
