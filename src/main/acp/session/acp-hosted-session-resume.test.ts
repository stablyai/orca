import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import {
  createAcpAgentConnection,
  type AcpAgentConnection,
  type AcpAgentConnectionOptions
} from '../process/acp-agent-connection'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { AGENT } from './testing/acp-hosted-agent.test-fixture'
import { AcpPromptRestorationError } from '../protocol/acp-prompt-request'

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
  withHost = true,
  extra: Partial<AcpAgentConnectionOptions> = {}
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
  const diagnostics: string[] = []
  const connection = createAcpAgentConnection(
    { command: process.execPath, args, cwd: folder, env: {} },
    {
      closesSession: true,
      ...(withHost ? { endSessionHost } : {}),
      promptBusy: GAJAE_CODE_ACP_DIALECT.promptBusy,
      pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork,
      onDiagnostic: (message) => diagnostics.push(message),
      ...(makeRoom ? { makeRoomForPrompt: GAJAE_CODE_ACP_DIALECT.makeRoomForPrompt } : {}),
      ...extra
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
    folder,
    log,
    connection,
    lines,
    diagnostics,
    endSessionHost,
    release: (flag: 'holdpause' | 'holdresume') => rmSync(`${log}.${flag}`),
    paused: () => existsSync(`${log}.paused`),
    replaceHost: () => writeFileSync(`${log}.replacement-host`, ''),
    setFlag: (flag: string, present = true) => {
      if (present) {
        writeFileSync(`${log}.${flag}`, '')
      } else {
        rmSync(`${log}.${flag}`)
      }
    },
    stopStreaming: () => rmSync(`${log}.streaming`),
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

it('does not extend the close deadline when Stop reaches an unanswered resume and retains owed pause', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const chat = await openPausedForMessage(['holdresume'])
  await cancelWaiting(chat)
  chat.connection.stopOwnWork()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const closed = chat.connection.close()
  try {
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await chat.closeSent()).toBe(true)
  } finally {
    vi.useRealTimers()
    await closed
    warned.mockRestore()
  }
  // Reopen the same session with an active goal; the owed pause must run before any new work.
  rmSync(`${chat.log}.paused`, { force: true })
  const beforeReopenPauses = chat.lines().filter((line) => line === 'goal pause').length
  const reopened = createAcpAgentConnection(
    {
      command: process.execPath,
      args: [
        '-e',
        AGENT,
        '--',
        chat.log,
        join(chat.folder, 'unreadable'),
        join(chat.folder, 'who'),
        'goal'
      ],
      cwd: chat.folder,
      env: {}
    },
    { closesSession: true, pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork }
  )
  disposals.push(() => reopened.close())
  await reopened.start({ cwd: chat.folder, mcpServers: [] })
  expect(chat.lines().filter((line) => line === 'goal pause').length).toBe(beforeReopenPauses + 1)
})

it('retains the message instead of restoring a pause across GJC host replacement', async () => {
  const chat = await openPausedForMessage(['holdpause'])
  chat.replaceHost()
  chat.release('holdpause')
  await eventually(() => expect(chat.lines()).toContain('goal pause answered'))
  chat.stopStreaming()
  await expect(chat.waiting).resolves.toMatchObject({
    message: expect.stringContaining('did not confirm that it resumed')
  })
  expect(chat.lines()).toEqual(['silent', 'goal pause', 'goal pause answered'])
})

it('keeps an unconfirmed pause recoverable without sending or assuming it may resume', async () => {
  const chat = await openPausedForMessage(['holdpause'])
  chat.setFlag('unconfirmed-pause')
  chat.release('holdpause')
  const failure = await chat.waiting
  expect(failure).toBeInstanceOf(AcpPromptRestorationError)
  if (!(failure instanceof AcpPromptRestorationError)) {
    throw new Error('Expected an unconfirmed-pause recovery ID')
  }
  chat.stopStreaming()
  await expect(chat.connection.prompt([{ type: 'text', text: 'another draft' }])).rejects.toBe(
    failure
  )
  await expect(
    chat.connection.confirmOwnWorkStopped(
      failure.recoveryId,
      () => true,
      async () => {}
    )
  ).resolves.toBe(true)
  expect(chat.lines()).toEqual(['silent', 'goal pause', 'goal pause answered'])
})

it('does not resume a later pause of the same goal in the same host', async () => {
  const chat = await openPausedForMessage(['holdpause'])
  chat.release('holdpause')
  await eventually(() => expect(chat.lines()).toContain('goal pause answered'))
  chat.setFlag('replacement-pause')
  chat.stopStreaming()
  await expect(chat.waiting).resolves.toBeInstanceOf(AcpPromptRestorationError)
  expect(chat.lines()).toEqual(['silent', 'goal pause', 'goal pause answered'])
})

async function refusedGoalMessage() {
  const chat = await openPausedForMessage(['refuseresume'])
  chat.stopStreaming()
  const failure: unknown = await chat.waiting
  if (!(failure instanceof AcpPromptRestorationError)) {
    throw new Error('Expected the refused restore to leave a recoverable unsent message', {
      cause: failure
    })
  }
  return { ...chat, recoveryId: failure.recoveryId }
}

it('lets a person confirm only the same stopped goal before explicitly sending one message', async () => {
  const chat = await refusedGoalMessage()
  const other = await openGoalAgent()
  const firstWire = ['silent', 'goal pause', 'goal pause answered', 'goal resume']
  const send = (text: string) => chat.connection.prompt([{ type: 'text', text }])
  const holdSends = Promise.withResolvers<void>()
  const confirm = (id = chat.recoveryId) =>
    chat.connection.confirmOwnWorkStopped(
      id,
      () => true,
      () => holdSends.promise
    )

  await expect(send('second draft')).rejects.toBeInstanceOf(AcpPromptRestorationError)
  await expect(confirm(randomUUID())).resolves.toBe(false)
  await expect(
    other.connection.confirmOwnWorkStopped(
      chat.recoveryId,
      () => true,
      () => holdSends.promise
    )
  ).resolves.toBe(false)
  for (const flag of [
    'replacement-goal',
    'replacement-host',
    'replacement-incarnation',
    'unreadable-goal',
    'missing-context'
  ]) {
    chat.setFlag(flag)
    await expect(confirm()).resolves.toBe(false)
    await expect(send('second draft')).rejects.toBeInstanceOf(AcpPromptRestorationError)
    chat.setFlag(flag, false)
  }
  chat.setFlag('paused', false)
  await expect(confirm()).resolves.toBe(false)
  chat.setFlag('paused')
  chat.setFlag('streaming')
  await expect(confirm()).resolves.toBe(false)
  chat.setFlag('streaming', false)
  expect(chat.lines()).toEqual(firstWire)
  expect(other.lines()).toEqual([])

  let ownsChild = true
  await expect(
    chat.connection.confirmOwnWorkStopped(
      chat.recoveryId,
      () => ownsChild,
      async () => {
        ownsChild = false
      }
    )
  ).resolves.toBe(false)
  await expect(send('second draft')).rejects.toBeInstanceOf(AcpPromptRestorationError)

  const saving = Promise.withResolvers<void>()
  const stopping = chat.connection.confirmOwnWorkStopped(
    chat.recoveryId,
    () => true,
    () => {
      saving.resolve()
      return holdSends.promise
    }
  )
  await saving.promise
  await expect(send('second draft')).rejects.toBeInstanceOf(AcpPromptRestorationError)
  holdSends.resolve()
  await expect(stopping).resolves.toBe(true)
  expect(chat.lines()).toEqual(firstWire)
  await expect(send('later')).resolves.toEqual({ stopReason: 'end_turn' })
  expect(chat.lines()).toEqual([...firstWire, 'later'])
  expect(chat.paused()).toBe(true)
  await expect(confirm()).resolves.toBe(false)
})

it('only releases a saved recovery when a new connection confirms its own paused goal', async () => {
  const original = await openPausedForMessage(['refuseresume'])
  const observed = Promise.withResolvers<AcpPromptRestorationError['recovery']>()
  original.connection.trackGoalStopRecovery(observed.resolve, undefined, async () => false)
  original.stopStreaming()
  const saved = await observed.promise
  expect(saved.evidence?.goalId).toBe('fixture-goal')
  const beforeClose = await original.waiting
  expect(beforeClose).toBeInstanceOf(AcpPromptRestorationError)
  await original.connection.close()

  const reopened = await openGoalAgent()
  reopened.setFlag('paused')
  const { confirmGoalStopRecovery } = GAJAE_CODE_ACP_DIALECT
  if (!saved.evidence || !confirmGoalStopRecovery) {
    throw new Error('The stopped work must have saved evidence')
  }
  const evidence = saved.evidence
  reopened.connection.trackGoalStopRecovery(
    () => {},
    saved,
    (request) => confirmGoalStopRecovery(request, 'hosted', evidence)
  )
  const retry = () => reopened.connection.prompt([{ type: 'text', text: 'held' }])
  const confirm = () =>
    reopened.connection.confirmOwnWorkStopped(
      saved.id,
      () => true,
      async () => {}
    )
  reopened.setFlag('replacement-incarnation')
  await expect(confirm()).resolves.toBe(false)
  await expect(retry()).rejects.toMatchObject({ recovery: { id: saved.id } })
  reopened.setFlag('replacement-incarnation', false)
  expect(reopened.lines()).toEqual([])
  await expect(confirm()).resolves.toBe(true)
  await expect(reopened.connection.prompt([{ type: 'text', text: 'explicit' }])).resolves.toEqual({
    stopReason: 'end_turn'
  })
  expect(reopened.lines()).toEqual(['explicit'])
  expect(reopened.paused()).toBe(true)
})

it('bounds close while a goal Stop confirmation is unanswered and never accepts the late read', async () => {
  const chat = await refusedGoalMessage()
  chat.setFlag('holdgoalread')
  const holdSends = vi.fn(async () => {})
  const confirmed = chat.connection.confirmOwnWorkStopped(chat.recoveryId, () => true, holdSends)
  await eventually(() => expect(chat.lines().at(-1)).toBe('goal confirmation read'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const closed = chat.connection.close()
  try {
    await vi.advanceTimersByTimeAsync(2_999)
    expect(await chat.closeSent()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await chat.closeSent()).toBe(true)
  } finally {
    vi.useRealTimers()
    chat.setFlag('holdgoalread', false)
    await closed
  }
  await expect(confirmed).resolves.toBe(false)
  expect(holdSends).not.toHaveBeenCalled()
  expect(chat.lines()).toEqual([
    'silent',
    'goal pause',
    'goal pause answered',
    'goal resume',
    'goal confirmation read',
    'session close'
  ])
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

it('does not overlap goal pauses or record recovery when Stop overtakes makeRoomForPrompt preflight', async () => {
  const chat = await openGoalAgent()
  const reported = vi.fn()
  chat.connection.trackGoalStopRecovery(reported, undefined, async () => false)
  await chat.connection.prompt([{ type: 'text', text: 'silent' }])
  chat.setFlag('holdhost')
  chat.setFlag('reject-duplicate-pause')
  const waiting = chat.connection.prompt([{ type: 'text', text: 'later' }]).catch((error) => error)
  await eventually(() => expect(chat.lines()).toContain('goal host read'))
  chat.connection.stopOwnWork()
  chat.setFlag('holdhost', false)
  await chat.connection.cancel()
  await expect(waiting).resolves.toEqual({ stopReason: 'cancelled' })
  await expect(chat.connection.close()).resolves.toBe(true)
  expect(reported).not.toHaveBeenCalled()
  expect(chat.lines().filter((line) => line === 'goal pause')).toHaveLength(1)
  expect(chat.paused()).toBe(true)

  const reopened = await openGoalAgent()
  reopened.setFlag('paused')
  await expect(reopened.connection.prompt([{ type: 'text', text: 'explicit' }])).resolves.toEqual({
    stopReason: 'end_turn'
  })
  expect(reopened.lines()).toEqual(['explicit'])
})

it('serializes Stop behind an in-flight prompt pause without issuing a duplicate pause', async () => {
  const chat = await openPausedForMessage(['holdpause'])
  const reported = vi.fn()
  chat.connection.trackGoalStopRecovery(reported, undefined, async () => false)
  chat.setFlag('reject-duplicate-pause')
  chat.connection.stopOwnWork()
  chat.release('holdpause')
  await chat.connection.cancel()
  await expect(chat.waiting).resolves.toEqual({ stopReason: 'cancelled' })
  await expect(chat.connection.close()).resolves.toBe(true)
  expect(reported).not.toHaveBeenCalled()
  expect(chat.lines().filter((line) => line === 'goal pause')).toHaveLength(1)
  expect(chat.lines()).not.toContain('goal resume')
  expect(chat.paused()).toBe(true)
})

it('retains unconfirmed pause recovery when Stop overlaps a pause RPC that genuinely fails', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    const chat = await openPausedForMessage(['holdpause'])
    const observed = Promise.withResolvers<AcpPromptRestorationError['recovery']>()
    chat.connection.trackGoalStopRecovery(observed.resolve, undefined, async () => false)
    chat.setFlag('unconfirmed-pause')
    chat.connection.stopOwnWork()
    chat.release('holdpause')
    await expect(chat.waiting).resolves.toEqual({ stopReason: 'cancelled' })
    const saved = await observed.promise
    expect(saved.evidence?.goalId).toBe('fixture-goal')
    chat.stopStreaming()
    await expect(chat.connection.prompt([{ type: 'text', text: 'blocked' }])).rejects.toMatchObject(
      {
        recovery: { id: saved.id }
      }
    )
    await expect(
      chat.connection.confirmOwnWorkStopped(
        saved.id,
        () => true,
        async () => {}
      )
    ).resolves.toBe(true)
  } finally {
    warned.mockRestore()
  }
})

it('does not extend the 3s close deadline or send a late pause when Stop waits on an unanswered prompt pause', async () => {
  const chat = await openPausedForMessage(['holdpause'])
  chat.connection.stopOwnWork()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const closed = chat.connection.close()
  try {
    await vi.advanceTimersByTimeAsync(2_999)
    expect(await chat.closeSent()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await chat.closeSent()).toBe(true)
  } finally {
    vi.useRealTimers()
    chat.release('holdpause')
    await closed
  }
  const closeIndex = chat.lines().indexOf('session close')
  expect(closeIndex).toBeGreaterThan(-1)
  expect(
    chat
      .lines()
      .slice(closeIndex + 1)
      .filter((line) => line === 'goal pause' || line === 'goal resume')
  ).toEqual([])
  // Owed pause stays retained for same-process reopen because the late pause never ran after close.
  rmSync(`${chat.log}.paused`, { force: true })
  const beforeReopenPauses = chat.lines().filter((line) => line === 'goal pause').length
  const reopened = createAcpAgentConnection(
    {
      command: process.execPath,
      args: [
        '-e',
        AGENT,
        '--',
        chat.log,
        join(chat.folder, 'unreadable'),
        join(chat.folder, 'who'),
        'goal'
      ],
      cwd: chat.folder,
      env: {}
    },
    { closesSession: true, pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork }
  )
  disposals.push(() => reopened.close())
  await reopened.start({ cwd: chat.folder, mcpServers: [] })
  expect(chat.lines().filter((line) => line === 'goal pause').length).toBe(beforeReopenPauses + 1)
})

it('serializes repeated stopOwnWork calls without overlapping duplicate pauses', async () => {
  const chat = await openGoalAgent(['holdpause'])
  await chat.connection.prompt([{ type: 'text', text: 'silent' }])
  chat.setFlag('reject-duplicate-pause')
  chat.connection.stopOwnWork()
  chat.connection.stopOwnWork()
  await eventually(() => expect(chat.lines()).toContain('goal pause'))
  chat.release('holdpause')
  await expect(chat.connection.close()).resolves.toBe(true)
  expect(chat.lines().filter((line) => line === 'goal pause')).toHaveLength(1)
  expect(chat.paused()).toBe(true)
})

it('blocks a late Stop pause write and retains owed pause when goal.list/get answers after the 3s close deadline', async () => {
  const chat = await openGoalAgent()
  await chat.connection.prompt([{ type: 'text', text: 'silent' }])
  chat.setFlag('holdgoalread')
  chat.setFlag('holdclose')
  chat.connection.stopOwnWork()
  await eventually(() => expect(chat.lines()).toContain('goal confirmation read'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const closed = chat.connection.close()
  try {
    await vi.advanceTimersByTimeAsync(2_999)
    expect(await chat.closeSent()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await chat.closeSent()).toBe(true)
  } finally {
    vi.useRealTimers()
  }
  try {
    // Keep session/close pending so the connection stays live while the late goal.list/get reply is processed.
    await eventually(() => expect(chat.lines()).toContain('session close'))
    chat.setFlag('holdgoalread', false)
    await chat.connection['stoppingOwnWork']
    expect(chat.diagnostics).toContainEqual(
      expect.stringContaining('ACP session close started before pause completed')
    )
    expect(chat.lines()).not.toContain('goal pause')
    expect(chat.paused()).toBe(false)
  } finally {
    chat.setFlag('holdclose', false)
    await expect(closed).resolves.toBe(true)
  }
  const reopened = createAcpAgentConnection(
    {
      command: process.execPath,
      args: [
        '-e',
        AGENT,
        '--',
        chat.log,
        join(chat.folder, 'unreadable'),
        join(chat.folder, 'who'),
        'goal'
      ],
      cwd: chat.folder,
      env: {}
    },
    { closesSession: true, pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork }
  )
  disposals.push(() => reopened.close())
  await reopened.start({ cwd: chat.folder, mcpServers: [] })
  expect(chat.lines().filter((line) => line === 'goal pause')).toHaveLength(1)
})

it('clears owed pause when Stop commits its pause before the close deadline expires', async () => {
  const chat = await openGoalAgent()
  await chat.connection.prompt([{ type: 'text', text: 'silent' }])
  chat.setFlag('holdgoalread')
  chat.connection.stopOwnWork()
  await eventually(() => expect(chat.lines()).toContain('goal confirmation read'))
  const closed = chat.connection.close()
  expect(await chat.closeSent()).toBe(false)
  chat.setFlag('holdgoalread', false)
  await expect(closed).resolves.toBe(true)
  const pauseIndex = chat.lines().indexOf('goal pause')
  const closeIndex = chat.lines().indexOf('session close')
  expect(pauseIndex).toBeGreaterThan(-1)
  expect(closeIndex).toBeGreaterThan(pauseIndex)
  expect(chat.paused()).toBe(true)
  // A fresh active goal on reopen must not receive a spurious owed pause after a committed Stop.
  rmSync(`${chat.log}.paused`, { force: true })
  const reopened = createAcpAgentConnection(
    {
      command: process.execPath,
      args: [
        '-e',
        AGENT,
        '--',
        chat.log,
        join(chat.folder, 'unreadable'),
        join(chat.folder, 'who'),
        'goal'
      ],
      cwd: chat.folder,
      env: {}
    },
    { closesSession: true, pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork }
  )
  disposals.push(() => reopened.close())
  await reopened.start({ cwd: chat.folder, mcpServers: [] })
  expect(chat.lines().filter((line) => line === 'goal pause')).toHaveLength(1)
})

it('keeps the reopened session non-sendable when the owed Stop pause still fails', async () => {
  const chat = await openGoalAgent()
  await chat.connection.prompt([{ type: 'text', text: 'silent' }])
  chat.setFlag('refusepause')
  chat.connection.stopOwnWork()
  await chat.connection['stoppingOwnWork']
  await expect(chat.connection.close()).resolves.toBe(true)
  const reopened = createAcpAgentConnection(
    {
      command: process.execPath,
      args: [
        '-e',
        AGENT,
        '--',
        chat.log,
        join(chat.folder, 'unreadable'),
        join(chat.folder, 'who'),
        'goal'
      ],
      cwd: chat.folder,
      env: {}
    },
    { closesSession: true, pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork }
  )
  disposals.push(() => reopened.close())
  await expect(reopened.start({ cwd: chat.folder, mcpServers: [] })).rejects.toThrow(
    /paused its stopped work/
  )
  chat.setFlag('refusepause', false)
  await expect(reopened.start({ cwd: chat.folder, mcpServers: [] })).resolves.toMatchObject({
    sessionId: 'hosted'
  })
})

it('stops and closes a hosted session when Full access revocation is refused', async () => {
  let run: (() => void) | undefined
  const chat = await openGoalAgent([], true, true, {
    askFromNow: GAJAE_CODE_ACP_DIALECT.askFromNow,
    onFullAccessBlocked: (callback) => {
      run = callback
      return () => {}
    }
  })
  await eventually(() => expect(run).toBeDefined())
  chat.setFlag('refuseask')
  run!()
  await eventually(() =>
    expect(chat.diagnostics).toContainEqual(expect.stringContaining('Full access was blocked'))
  )
  await eventually(() => expect(chat.connection.closed).toBe(true))
  expect(chat.lines()).toContain('permission_mode prompt')
  expect(chat.lines()).toContain('session close')
})

it('retains owed pause when an already-dispatched Stop pause answers late after session close starts', async () => {
  const chat = await openGoalAgent(['holdpause'])
  await chat.connection.prompt([{ type: 'text', text: 'silent' }])
  chat.setFlag('holdclose')
  chat.connection.stopOwnWork()
  await eventually(() => expect(chat.lines()).toContain('goal pause'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const closed = chat.connection.close()
  try {
    await vi.advanceTimersByTimeAsync(2_999)
    expect(await chat.closeSent()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await chat.closeSent()).toBe(true)
  } finally {
    vi.useRealTimers()
  }
  try {
    // Keep session/close pending so the successful pause response actually arrives and settles on the live peer.
    await eventually(() => expect(chat.lines()).toContain('session close'))
    chat.release('holdpause')
    await chat.connection['stoppingOwnWork']
    expect(chat.lines()).toContain('goal pause answered')
    expect(chat.diagnostics).toEqual([])
  } finally {
    chat.setFlag('holdclose', false)
    await expect(closed).resolves.toBe(true)
  }
  rmSync(`${chat.log}.paused`, { force: true })
  const beforeReopenPauses = chat.lines().filter((line) => line === 'goal pause').length
  const reopened = createAcpAgentConnection(
    {
      command: process.execPath,
      args: [
        '-e',
        AGENT,
        '--',
        chat.log,
        join(chat.folder, 'unreadable'),
        join(chat.folder, 'who'),
        'goal'
      ],
      cwd: chat.folder,
      env: {}
    },
    { closesSession: true, pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork }
  )
  disposals.push(() => reopened.close())
  await reopened.start({ cwd: chat.folder, mcpServers: [] })
  expect(chat.lines().filter((line) => line === 'goal pause')).toHaveLength(beforeReopenPauses + 1)
})
