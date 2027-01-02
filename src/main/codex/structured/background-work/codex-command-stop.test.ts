import { expect, it } from 'vitest'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { CodexBackgroundTaskTracker } from './codex-background-task-tracker'
import { stopCodexCommand } from './codex-command-stop'

const MAIN = 'thread-main'

/** A chat on turn-1 whose Codex keeps a list of running processes, `stubborn` ones included. */
function chat(stubborn: readonly string[] = []) {
  const backgroundTasks = new CodexBackgroundTaskTracker(MAIN)
  const running = new Map<string, string>()
  const notes: string[] = []
  const request = async (method: string, params: Record<string, string>) => {
    if (method === 'thread/inject_items') {
      notes.push(JSON.stringify(params))
    }
    if (method === 'thread/backgroundTerminals/terminate' && !stubborn.includes(params.processId)) {
      running.delete(params.processId)
    }
    return method === 'thread/backgroundTerminals/list'
      ? { data: [...running].map(([processId, itemId]) => ({ processId, itemId })) }
      : {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopping and interrupting read only these fields.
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
    notes,
    survivors: () => [...running.values()],
    stop: (callId: string) =>
      stopCodexCommand(sessions, { sessionId: 'chat', fence: 1, callId }, undefined)
  }
}

it('ends only the named command, and tells Codex once who did it', async () => {
  const current = chat(['process-stubborn'])
  current.start('commandExecution', 'first')
  current.start('commandExecution', 'named')
  current.start('commandExecution', 'stubborn')
  expect(await current.stop('named')).toEqual({ cancelled: true })
  expect(current.survivors()).toEqual(['first', 'stubborn'])
  expect(current.notes).toHaveLength(1)
  expect(current.notes[0]).toContain('run named')

  // The app asks again while a command stays up; the agent's context gets one note.
  expect(await current.stop('stubborn')).toEqual({ cancelled: false })
  expect(await current.stop('stubborn')).toEqual({ cancelled: false })
  expect(current.notes).toHaveLength(2)
  expect(await current.stop('gone')).toEqual({ cancelled: false })
})

it('ends an approved command, whose process only the list names', async () => {
  const current = chat()
  current.start('commandExecution', 'other')
  current.startApproved('approved')
  expect(await current.stop('approved')).toEqual({ cancelled: true })
  expect(current.survivors()).toEqual(['other'])
})

it('ends nothing when a later turn reused the item ID of a running command', async () => {
  const current = chat()
  current.start('commandExecution', 'reused')
  current.start('commandExecution', 'reused', MAIN, 'turn-2')
  expect(await current.stop('reused')).toEqual({ cancelled: false })
  expect(current.survivors()).toEqual(['reused'])
  expect(current.notes).toEqual([])
})
