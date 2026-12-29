import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createOwnerQuestionHarness, PANE_A } from './owner-question-harness.test-fixture'

type AgentAbove = { pid: number; agent: string; start: string }
const agentAbove = new Map<number, AgentAbove | null>()
const running = (pid: number) => [...agentAbove.values()].find((entry) => entry?.pid === pid)

vi.mock('./hand-typed-agent-caller', () => ({
  paneAgentOfCaller: async (_context: unknown, callerPid: number | undefined) => {
    const found = callerPid === undefined ? null : agentAbove.get(callerPid)
    return found
      ? {
          paneKey: PANE_A,
          agent: { pid: found.pid, agent: found.agent },
          processIncarnation: 'pty_a:inc_1'
        }
      : null
  },
  handTypedAgentOf: async () => null,
  askerProcessOf: async ({ pid, agent }: { pid: number; agent: string }) => {
    const found = running(pid)
    return found ? { pid, start: found.start, agent } : null
  }
}))

vi.mock('#shared/agent-status/process/agent-process-presence-probe', () => ({
  readAgentProcess: async (pid: number) => {
    const found = running(pid)
    return found
      ? { verdict: 'live', zombie: false, startTime: found.start }
      : { verdict: 'exited' }
  }
}))

let h: ReturnType<typeof createOwnerQuestionHarness>
beforeEach(() => {
  h = createOwnerQuestionHarness()
  agentAbove.clear()
})
afterEach(() => h.db.close())

const Listed = z.object({ messages: z.array(z.object({ answerText: z.string().nullable() })) })
const answersSeenBy = async (callerProcessId: number | undefined) =>
  Listed.parse(
    await h.call(
      'ownerMessages.list',
      { kind: 'question', all: true, ...(callerProcessId ? { callerProcessId } : {}) },
      h.asAgentIn(PANE_A)
    )
  ).messages.map((message) => message.answerText)

it("keeps a launched asker's answer from every other process that carries its launch token", async () => {
  agentAbove.set(101, { pid: 100, agent: 'claude', start: 'Mon Dec 28 10:00:00 2026' })
  const asked = z
    .object({ message: z.object({ id: z.string() }) })
    .parse(
      await h.call(
        'ownerMessages.add',
        { kind: 'question', title: 'Ship it?', callerProcessId: 101 },
        h.asAgentIn(PANE_A)
      )
    )
  await h.answer(asked.message.id, 'yes', h.context('owner'))
  expect(await answersSeenBy(101)).toEqual(['yes'])

  agentAbove.set(200, null)
  expect(await answersSeenBy(200)).toEqual([])
  expect(await answersSeenBy(undefined)).toEqual([])
  agentAbove.set(301, { pid: 300, agent: 'codex', start: 'Mon Dec 28 10:05:00 2026' })
  expect(await answersSeenBy(301)).toEqual([])

  agentAbove.delete(101)
  agentAbove.set(401, { pid: 100, agent: 'claude', start: 'Mon Dec 28 10:09:00 2026' })
  expect(await answersSeenBy(401)).toEqual([])
})
