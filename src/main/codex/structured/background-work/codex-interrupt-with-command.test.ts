import { expect, it } from 'vitest'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { CodexBackgroundTaskTracker } from './codex-background-task-tracker'
import { interruptCodexTurnAndCommand } from './codex-interrupt-with-command'

const MAIN = 'thread-main'

/** A chat on turn-1 whose Codex keeps a list of running processes. */
function chat() {
  const backgroundTasks = new CodexBackgroundTaskTracker(MAIN)
  const running = new Map<string, string>()
  const request = async (method: string, params: Record<string, string>) => {
    if (method === 'thread/backgroundTerminals/terminate') {
      running.delete(params.processId)
    }
    return method === 'thread/backgroundTerminals/list'
      ? { data: [...running].map(([processId, itemId]) => ({ processId, itemId })) }
      : {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: interrupting reads only these fields.
  const session = {
    threadId: MAIN,
    fence: 1,
    ended: false,
    backgroundTasks,
    connection: { request },
    dispatchEchoes: { hasOpened: () => true }
  } as unknown as CodexSession
  const sessions = new Map([['chat', session]])
  /** Codex starts an approved command without naming its process. */
  const startApproved = (id: string) => {
    backgroundTasks.observe({
      method: 'item/started',
      threadId: MAIN,
      params: { turnId: 'turn-1', item: { type: 'commandExecution', id, status: 'inProgress' } }
    })
    running.set(`process-${id}`, id)
  }
  const start = (type: string, id: string, threadId = MAIN, turnId = 'turn-1') => {
    const command = type === 'commandExecution'
    backgroundTasks.observe({
      method: 'item/started',
      threadId,
      params: {
        turnId,
        item: {
          type,
          id,
          ...(command
            ? {
                status: 'inProgress',
                source: 'unifiedExecStartup',
                command: `run ${id}`,
                processId: `process-${id}`
              }
            : {})
        }
      }
    })
    if (command) {
      running.set(`process-${id}`, id)
      backgroundTasks.adoptListed([{ threadId, processId: `process-${id}`, itemId: id }])
    }
  }
  return {
    start,
    startApproved,
    survivors: () => [...running.values()],
    interrupt: (endsCommand?: true) =>
      interruptCodexTurnAndCommand(
        sessions,
        { sessionId: 'chat', fence: 1, turnId: 'turn-1', ...(endsCommand ? { endsCommand } : {}) },
        {}
      )
  }
}

it('an interrupt for a message ends the command its turn waits on', async () => {
  const current = chat()
  current.start('commandExecution', 'loop')
  // The person's own steer is no step of the agent.
  current.start('userMessage', 'steer')
  expect(await current.interrupt(true)).toMatchObject({ cancelled: true })
  expect(current.survivors()).toEqual([])
})

it('spares a server the agent moved on from, by writing or by another command', async () => {
  const writing = chat()
  writing.start('commandExecution', 'server')
  writing.start('agentMessage', 'essay')
  await writing.interrupt(true)
  expect(writing.survivors()).toEqual(['server'])

  const working = chat()
  working.start('commandExecution', 'server')
  working.start('commandExecution', 'loop')
  await working.interrupt(true)
  expect(working.survivors()).toEqual(['server'])
})

it("spares a subagent's command, and still ends the chat's own", async () => {
  const waiting = chat()
  waiting.start('collabAgentToolCall', 'wait')
  waiting.start('commandExecution', 'child-loop', 'thread-child', 'turn-child')
  await waiting.interrupt(true)
  expect(waiting.survivors()).toEqual(['child-loop'])

  const both = chat()
  both.start('commandExecution', 'own-loop')
  both.start('commandExecution', 'child-loop', 'thread-child', 'turn-child')
  await both.interrupt(true)
  expect(both.survivors()).toEqual(['child-loop'])
})

it('spares a command of another turn, and every command when not asked', async () => {
  const earlier = chat()
  earlier.start('commandExecution', 'older', MAIN, 'turn-0')
  await earlier.interrupt(true)
  expect(earlier.survivors()).toEqual(['older'])

  const plain = chat()
  plain.start('commandExecution', 'loop')
  await plain.interrupt()
  expect(plain.survivors()).toEqual(['loop'])
})

it('ends an approved command, whose process only the list names', async () => {
  const current = chat()
  current.start('commandExecution', 'server')
  current.startApproved('approved')
  await current.interrupt(true)
  expect(current.survivors()).toEqual(['server'])
})

it("spares an earlier turn's command whose item ID this turn reused", async () => {
  const current = chat()
  current.start('commandExecution', 'reused', MAIN, 'turn-0')
  current.start('commandExecution', 'reused')
  await current.interrupt(true)
  expect(current.survivors()).toEqual(['reused'])
})
