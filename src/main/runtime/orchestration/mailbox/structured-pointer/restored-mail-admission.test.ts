import { afterEach, expect, it, vi } from 'vitest'
import { allowBotChatRestartWake, wakeStructuredMailQueue } from './restored-mail-admission'

const SESSION = 'bot-chat'
const MAILBOX = `orca_session_id:${SESSION}`

afterEach(() => allowBotChatRestartWake(null))

/** A released bot chat whose journal holds no cards and the given pending sends. */
function botChat(pending: { origin: string; source?: { kind: string } }[], cut: unknown = null) {
  const steps: string[] = []
  const writes: unknown[] = []
  const journal = {
    queuedMessages: { pauses: async () => [{ reason: 'restarted' }], list: async () => [] },
    reads: { pendingSubmissions: async () => pending, orcaStopCut: async () => cut },
    write: async (operation: unknown) => {
      steps.push('lift')
      writes.push(operation)
    }
  }
  const wakeQueuedMessages = Object.assign(
    vi.fn(() => steps.push('plain wake')),
    { andDeliver: vi.fn(async () => void steps.push('deliver')) }
  )
  const host = {
    deps: {
      store: {
        getRecord: () => ({
          lease: { claimStatus: 'released' },
          location: { workspaceId: 'w', executionHostId: null }
        }),
        isSessionExplicitlyClosed: () => false,
        getConversation: () => ({ currentFence: 3 })
      }
    },
    conversation: async () => {
      steps.push('open')
      return { journal }
    },
    serialize: async <T>(_sessionId: string, task: () => Promise<T>) => {
      steps.push('lane')
      const result = await task()
      steps.push('lane end')
      return result
    },
    wakeQueuedMessages
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake serves every host member the wake reads.
  const wake = () => wakeStructuredMailQueue(host as never, SESSION, MAILBOX)
  return { steps, writes, wake }
}

it('lifts a bot chat restart hold on its lane after opening it, and delivers after the lane', async () => {
  allowBotChatRestartWake((sessionId) => sessionId === SESSION)
  const chat = botChat([{ origin: 'host', source: { kind: 'agent' } }])
  await chat.wake()
  expect(chat.steps).toEqual(['open', 'lane', 'lift', 'lane end', 'deliver'])
  expect(chat.writes).toEqual([{ kind: 'queue-resume', fence: 3, onlyRestarted: true }])
})

it('only wakes a bot chat plainly while a host send, a person send, or an Orca stop cut is there', async () => {
  allowBotChatRestartWake((sessionId) => sessionId === SESSION)
  for (const chat of [
    botChat([{ origin: 'host' }]),
    botChat([{ origin: 'client' }]),
    botChat([], { turnItemId: 'cut-turn' })
  ]) {
    await chat.wake()
    expect(chat.steps).toEqual(['open', 'lane', 'lane end', 'plain wake'])
    expect(chat.writes).toEqual([])
  }
})

it('opens no journal for a bot chat before this start knows what the last run cut', async () => {
  const chat = botChat([{ origin: 'host', source: { kind: 'agent' } }])
  await chat.wake()
  expect(chat.steps).toEqual(['plain wake'])
})
