import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import { createAcpAgentConnection, type AcpAgentConnection } from '../process/acp-agent-connection'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { AGENT } from './testing/acp-hosted-agent.test-fixture'

const disposals: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0).toReversed()) {
    await dispose()
  }
})

/** A started goal chat, with or without the dialect that pauses a goal for a message. */
async function openGoalAgent(
  flags: ('holdpause' | 'holdresume' | 'refuseresume' | 'refuseclose')[] = [],
  makeRoom = true,
  withHost = true
) {
  const folder = await mkdtemp(join(tmpdir(), 'orca-acp-hosted-resume-'))
  const log = join(folder, 'log')
  writeFileSync(log, '')
  writeFileSync(`${log}.logcancel`, '')
  for (const flag of flags) {
    writeFileSync(`${log}.${flag}`, '')
  }
  const args = ['-e', AGENT, '--', log, join(folder, 'unreadable'), join(folder, 'who'), 'goal']
  const endSessionHost = vi.fn(async () => undefined)
  const connection = createAcpAgentConnection(
    { command: process.execPath, args, cwd: folder, env: {} },
    {
      closesSession: true,
      ...(withHost ? { endSessionHost } : {}),
      promptBusy: GAJAE_CODE_ACP_DIALECT.promptBusy,
      pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork,
      ...(makeRoom ? { makeRoomForPrompt: GAJAE_CODE_ACP_DIALECT.makeRoomForPrompt } : {})
    }
  )
  disposals.push(
    () => rm(folder, { recursive: true, force: true }),
    () => connection.close()
  )
  const lines = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  await connection.start({ cwd: folder, mcpServers: [] })
  const requested = vi.spyOn(connection['peer'], 'request')
  return {
    connection,
    lines,
    endSessionHost,
    release: (flag: 'holdpause' | 'holdresume') => rmSync(`${log}.${flag}`),
    paused: () => existsSync(`${log}.paused`),
    /** Whether the close has been written; settled promises have run by the time it is read. */
    closeSent: async () => {
      await tick()
      return requested.mock.calls.some(([method]) => method === 'session/close')
    },
    /** Every answer the agent wrote before this one has been read. */
    caughtUp: () => connection.requestExtension('_test/ping', {})
  }
}

/** A connection with a message waiting on a goal it asked to pause, inside the goal's own turn. */
async function openPausedForMessage(flags: ('holdpause' | 'holdresume' | 'refuseresume')[] = []) {
  const chat = await openGoalAgent(flags)
  await chat.connection.prompt([{ type: 'text', text: 'silent' }])
  const waiting = chat.connection.prompt([{ type: 'text', text: 'later' }]).catch((error) => error)
  await eventually(() => expect(chat.lines()).toContain('goal pause'))
  return { ...chat, waiting }
}

/** What the agent saw of a waiting message's goal, from its pause to the session's close. */
const RESUMED_THEN_CLOSED = [
  'silent',
  'goal pause',
  'goal pause answered',
  'session cancel',
  'goal resume',
  'goal resume answered',
  'session close'
]

type PausedChat = {
  connection: AcpAgentConnection
  lines: () => string[]
  waiting: Promise<unknown>
}

/** As a close does: the turn is cancelled, which resumes the goal without awaiting it. */
async function cancelWaiting(chat: PausedChat) {
  await eventually(() => expect(chat.lines()).toContain('goal pause answered'))
  await chat.connection.cancel()
  await expect(chat.waiting).resolves.toEqual({ stopReason: 'cancelled' })
  await eventually(() => expect(chat.lines()).toContain('goal resume'))
}

it('closes the session only after the resume a cancel sent is answered', async () => {
  const chat = await openPausedForMessage(['holdresume'])
  await cancelWaiting(chat)
  const closed = chat.connection.close()
  expect(await chat.closeSent()).toBe(false)
  chat.release('holdresume')
  await expect(closed).resolves.toBe(true)
  expect(chat.lines()).toEqual(RESUMED_THEN_CLOSED)
  expect(chat.paused()).toBe(false)
})

it('closes a session once, after the resume, when asked to close twice', async () => {
  const chat = await openPausedForMessage(['holdresume'])
  await cancelWaiting(chat)
  const first = chat.connection.close()
  const second = chat.connection.close()
  expect(await chat.closeSent()).toBe(false)
  chat.release('holdresume')
  await expect(Promise.all([first, second])).resolves.toEqual([true, true])
  expect(chat.lines()).toEqual(RESUMED_THEN_CLOSED)
})

it.each([
  ['answered', []],
  ['refused', ['refuseresume' as const]]
])('does not hold a close for a resume already %s', async (_case, flags) => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const chat = await openPausedForMessage(flags)
  await cancelWaiting(chat)
  await chat.caughtUp()
  const closed = chat.connection.close()
  expect(await chat.closeSent()).toBe(true)
  await expect(closed).resolves.toBe(true)
  expect(warned).toHaveBeenCalledTimes(flags.length > 0 ? 1 : 0)
  warned.mockRestore()
})

it('stops waiting for a resume never answered at the close deadline', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const chat = await openPausedForMessage(['holdresume'])
  await cancelWaiting(chat)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let closed: Promise<boolean>
  try {
    closed = chat.connection.close()
    await vi.advanceTimersByTimeAsync(2_999)
    expect(await chat.closeSent()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await chat.closeSent()).toBe(true)
  } finally {
    vi.useRealTimers()
  }
  await expect(closed).resolves.toBe(true)
  warned.mockRestore()
})

it('does not wait for a resume once the connection is lost', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const chat = await openPausedForMessage(['holdresume'])
  await cancelWaiting(chat)
  chat.connection['peer'].close(new Error('pipe broke'))
  const closed = chat.connection.close()
  expect(await chat.closeSent()).toBe(false)
  expect(chat.endSessionHost).toHaveBeenCalledTimes(1)
  await expect(closed).resolves.toBe(true)
  warned.mockRestore()
})

it('resumes a goal whose pause was still unanswered when the close came', async () => {
  const chat = await openPausedForMessage(['holdpause', 'holdresume'])
  const closed = chat.connection.close()
  expect(await chat.closeSent()).toBe(false)
  chat.release('holdpause')
  await eventually(() => expect(chat.lines()).toContain('goal resume'))
  expect(await chat.closeSent()).toBe(false)
  chat.release('holdresume')
  await expect(closed).resolves.toBe(true)
  await expect(chat.waiting).resolves.toEqual({ stopReason: 'cancelled' })
  expect(chat.lines()).toEqual([
    'silent',
    'goal pause',
    'goal pause answered',
    'goal resume',
    'goal resume answered',
    'session close'
  ])
  expect(chat.paused()).toBe(false)
})

it('closes an agent with no goal pause at once, with a prompt still in flight', async () => {
  const chat = await openGoalAgent([], false)
  const waiting = chat.connection.prompt([{ type: 'text', text: 'hold' }]).catch((error) => error)
  await eventually(() => expect(chat.lines()).toEqual(['hold']))
  const closed = chat.connection.close()
  expect(await chat.closeSent()).toBe(true)
  await expect(closed).resolves.toBe(true)
  await expect(waiting).resolves.toBeInstanceOf(Error)
  expect(chat.lines()).toContain('session close')
  expect(chat.endSessionHost).not.toHaveBeenCalled()
})

it('reports a failed session close as unproven when no host can end it', async () => {
  const chat = await openGoalAgent(['refuseclose'], true, false)
  await expect(chat.connection.close()).resolves.toBe(false)
  expect(chat.endSessionHost).not.toHaveBeenCalled()
})

it('reports a closed connection as unproven when no host can end its session', async () => {
  const chat = await openGoalAgent([], true, false)
  chat.connection['peer'].close(new Error('gone'))
  await expect(chat.connection.close()).resolves.toBe(false)
})

it('leaves a goal a person Stopped paused through the close', async () => {
  const chat = await openPausedForMessage()
  await eventually(() => expect(chat.lines()).toContain('goal pause answered'))
  chat.connection.stopOwnWork()
  await chat.connection.cancel()
  await expect(chat.connection.close()).resolves.toBe(true)
  expect(chat.lines()).not.toContain('goal resume')
  expect(chat.lines().at(-1)).toBe('session close')
  expect(chat.paused()).toBe(true)
})
