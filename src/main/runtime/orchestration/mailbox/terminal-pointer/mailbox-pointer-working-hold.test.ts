import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { eraseRpcMethods, isStreamingMethod } from '../../../rpc/core'
import { ORCHESTRATION_SEND_METHODS } from '../../../rpc/methods/orchestration/messaging/send-methods'
import { ORCHESTRATION_CHECK_METHODS } from '../../../rpc/methods/orchestration/messaging/check-methods'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../db/messages/mailbox-routing-page'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import {
  createDatabase,
  createRuntime,
  isMailboxPointer,
  PANE_KEY,
  PTY_ID,
  SECOND_PTY_ID,
  sqliteFor,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

const TITLES = {
  claude: { working: '⠋ Claude Code', idle: '✳ Claude Code' },
  codex: { working: '⠋ Codex', idle: 'Codex done' }
}
const COORDINATOR = 'term_coord'
const COORDINATOR_PANE = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const methods = eraseRpcMethods([...ORCHESTRATION_SEND_METHODS, ...ORCHESTRATION_CHECK_METHODS])

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

/** A Claude or Codex worker terminal mid-turn on a Dispatch. */
async function setUp(
  agent: keyof typeof TITLES,
  options: { hookRows?: () => AgentStatusIpcPayload[] } = {}
) {
  vi.useFakeTimers()
  const db = createDatabase('orca-pointer-working-hold-')
  const { runtime, write, notifyAgentStatusRowChanged } = await createRuntime(db, {
    launchAgent: agent,
    foregroundProcess: agent,
    ...(options.hookRows ? { getPublicAgentStatusSnapshotForPane: options.hookRows } : {})
  })
  const paneKeyOf = runtime.getTerminalPaneKey.bind(runtime)
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === COORDINATOR ? COORDINATOR_PANE : paneKeyOf(handle)
  )
  await runtime.listTerminals()
  const title = async (state: 'working' | 'idle', rawTitle = TITLES[agent][state]) => {
    runtime.onPtyData(PTY_ID, `\x1b]0;${rawTitle}\x07`, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
  }
  await title('working')
  const run = db.createRun({
    objective: 'Coalesce wake-ups',
    coordinatorHandle: COORDINATOR,
    coordinatorPaneKey: COORDINATOR_PANE
  })
  const task = db.createTask({ spec: 'long tool call', runId: run.id })
  const dispatch = createRootDispatch(
    db,
    task.id,
    TERMINAL_HANDLE,
    PANE_KEY,
    undefined,
    runtime.getTerminalProcessIncarnation(TERMINAL_HANDLE) ?? undefined
  )
  const mailbox = `dispatch:${dispatch.id}`
  const call = async (name: string, params: Record<string, unknown>) => {
    const method = methods.find((candidate) => candidate.name === name)
    if (!method || isStreamingMethod(method)) {
      throw new Error(`No ${name}`)
    }
    await method.handler(method.params?.parse(params), { runtime })
  }
  const post = (subject: string) =>
    call('orchestration.send', { from: COORDINATOR, to: mailbox, subject, body: 'Plan.' })
  const send = async (subject: string) => {
    await post(subject)
    await vi.advanceTimersByTimeAsync(1_000)
  }
  const check = () =>
    call('orchestration.check', { terminal: TERMINAL_HANDLE, terminalPaneKey: PANE_KEY })
  const typed = () =>
    write.mock.calls.filter(([ptyId]) => ptyId === PTY_ID).map(([, data]) => String(data))
  const pointers = () => typed().filter(isMailboxPointer).length
  return {
    db,
    dispatch,
    mailbox,
    post,
    send,
    check,
    title,
    typed,
    pointers,
    notifyAgentStatusRowChanged
  }
}

it('keeps one wake-up pointer while a working worker has not read the queued mail', async () => {
  const { db, mailbox, send, pointers } = await setUp('codex')
  try {
    await send('First')
    expect(pointers()).toBe(1)
    await send('Second')
    expect(pointers()).toBe(1)

    const messages = db
      .getAllMessagesForHandle(mailbox)
      .sort((left, right) => left.sequence - right.sequence)
    expect(messages.map(({ subject }) => subject)).toEqual(['First', 'Second'])
    expect(messages.filter(({ delivered_at }) => delivered_at !== null)).toHaveLength(1)

    db.markAsRead(
      messages.map(({ id }) => id),
      { kind: 'terminal', handle: TERMINAL_HANDLE }
    )
    await send('Third')
    expect(pointers()).toBe(2)
  } finally {
    db.close()
  }
})

it('stages a wake-up when a running check has already claimed the earlier notice', async () => {
  const { db, dispatch, mailbox, send, pointers } = await setUp('codex')
  try {
    await send('First')
    expect(pointers()).toBe(1)
    db.getOrCreateMailboxDelivery({
      runId: dispatch.run_id,
      mailboxHandle: mailbox,
      consumerGeneration: dispatch.consumer_generation,
      consumerSource: 'dispatch'
    })
    await send('Second')
    await vi.advanceTimersByTimeAsync(4_000)
    expect(pointers()).toBe(2)
  } finally {
    db.close()
  }
})

it('wakes again when a full check batch leaves unread mail', async () => {
  const { db, mailbox, post, send, check, pointers } = await setUp('codex')
  try {
    await send('First')
    expect(pointers()).toBe(1)
    for (let index = 0; index < ORCHESTRATION_DELIVERY_BATCH_LIMIT; index++) {
      await post(`Queued ${index}`)
    }
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pointers()).toBe(1)

    await check()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pointers()).toBe(2)
    expect(db.getAllMessagesForHandle(mailbox).filter(({ read }) => !read)).toHaveLength(1)
  } finally {
    db.close()
  }
})

it('wakes the idle worker for mail its unread working-turn pointer held back', async () => {
  const { db, mailbox, send, title, typed, pointers } = await setUp('codex')
  try {
    await send('First')
    await send('Second')
    expect(pointers()).toBe(1)

    await title('idle')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pointers()).toBe(2)
    expect(typed().at(-1)).toBe('\r')
    expect(db.getAllMessagesForHandle(mailbox).filter(({ read }) => !read)).toHaveLength(2)
  } finally {
    db.close()
  }
})

it('wakes on an idle title when a fresh hook still reports working', async () => {
  const startedAt = Date.now() - 1_000
  const hookRows = (): AgentStatusIpcPayload[] => [
    {
      paneKey: PANE_KEY,
      terminalHandle: TERMINAL_HANDLE,
      connectionId: null,
      agentType: 'codex',
      state: 'working',
      prompt: '',
      receivedAt: Date.now(),
      stateStartedAt: startedAt,
      mainAgent: { state: 'working', stateStartedAt: startedAt }
    }
  ]
  const { db, send, title, typed, pointers } = await setUp('codex', { hookRows })
  try {
    await send('First')
    await send('Second')
    expect(pointers()).toBe(1)

    await title('idle')
    await vi.advanceTimersByTimeAsync(1_000)

    expect(pointers()).toBe(2)
    expect(typed().at(-1)).toBe('\r')
  } finally {
    db.close()
  }
})

it('does not treat an idle-to-idle title refresh as coming to rest', async () => {
  const startedAt = Date.now() - 1_000
  const hookRows = (): AgentStatusIpcPayload[] => [
    {
      paneKey: PANE_KEY,
      terminalHandle: TERMINAL_HANDLE,
      connectionId: null,
      agentType: 'codex',
      state: 'working',
      prompt: '',
      receivedAt: Date.now(),
      stateStartedAt: startedAt,
      mainAgent: { state: 'working', stateStartedAt: startedAt }
    }
  ]
  const { db, send, title, pointers } = await setUp('codex', { hookRows })
  try {
    await send('First')
    await send('Second')
    expect(pointers()).toBe(1)

    await title('idle')
    expect(pointers()).toBe(2)

    await send('Third')
    expect(pointers()).toBe(2)

    // This is an input edge, but the worker was already idle. It must not retire
    // the current turn's take while the hook still reports it as working.
    await title('idle', 'Codex ready')
    expect(pointers()).toBe(2)
  } finally {
    db.close()
  }
})

it.each(['claude', 'codex'] as const)(
  '%s: types new mail at once in a later turn when an earlier turn left its pointer mail unread',
  async (agent) => {
    const { db, send, title, typed, pointers } = await setUp(agent)
    try {
      await send('First')
      expect(pointers()).toBe(1)
      await title('idle')
      await vi.advanceTimersByTimeAsync(1_000)
      await title('working')

      await send('Second')
      expect(pointers()).toBe(2)
      expect(typed().at(-1)).toBe('\r')
    } finally {
      db.close()
    }
  }
)

it('uses a fresh hook working start when the agent never reports an idle title', async () => {
  let startedAt = Date.now() - 1_000
  const hookRows = (): AgentStatusIpcPayload[] => [
    {
      paneKey: PANE_KEY,
      terminalHandle: TERMINAL_HANDLE,
      connectionId: null,
      agentType: 'codex',
      state: 'working',
      prompt: '',
      receivedAt: Date.now(),
      stateStartedAt: startedAt,
      mainAgent: { state: 'working', stateStartedAt: startedAt }
    }
  ]
  const { db, send, typed, pointers } = await setUp('codex', { hookRows })
  try {
    await send('First')
    expect(pointers()).toBe(1)

    // Same working title; the hook is the only evidence that a new turn began.
    startedAt = Date.now() + 60_000
    await send('Second')
    expect(pointers()).toBe(2)
    expect(typed().at(-1)).toBe('\r')
  } finally {
    db.close()
  }
})

it('holds mail delivered in the same millisecond as the working stretch starts', async () => {
  const deliveredAt = '2026-12-12 00:00:00.123'
  const startedAt = Date.parse('2026-12-12T00:00:00.123Z')
  const hookRows = (): AgentStatusIpcPayload[] => [
    {
      paneKey: PANE_KEY,
      terminalHandle: TERMINAL_HANDLE,
      connectionId: null,
      agentType: 'codex',
      state: 'working',
      prompt: '',
      receivedAt: Date.now(),
      stateStartedAt: startedAt,
      mainAgent: { state: 'working', stateStartedAt: startedAt }
    }
  ]
  const { db, mailbox, send, pointers } = await setUp('codex', { hookRows })
  try {
    await send('First')
    sqliteFor(db)
      .prepare('UPDATE messages SET delivered_at = ? WHERE to_handle = ?')
      .run(deliveredAt, mailbox)

    await send('Second')
    expect(pointers()).toBe(1)
  } finally {
    db.close()
  }
})

it('delivers held mail when a hook reports rest without an idle title', async () => {
  let state: 'working' | 'done' = 'working'
  const startedAt = Date.now() - 1_000
  const hookRows = (): AgentStatusIpcPayload[] => [
    {
      paneKey: PANE_KEY,
      terminalHandle: TERMINAL_HANDLE,
      connectionId: null,
      agentType: 'codex',
      state,
      prompt: '',
      receivedAt: Date.now(),
      stateStartedAt: startedAt,
      mainAgent: { state, stateStartedAt: startedAt }
    }
  ]
  const { db, send, typed, pointers, notifyAgentStatusRowChanged } = await setUp('codex', {
    hookRows
  })
  try {
    await send('First')
    await send('Second')
    expect(pointers()).toBe(1)

    state = 'done'
    notifyAgentStatusRowChanged(PANE_KEY)
    await vi.advanceTimersByTimeAsync(1_000)

    expect(pointers()).toBe(2)
    expect(typed().at(-1)).toBe('\r')
  } finally {
    db.close()
  }
})

it.each([
  ['another terminal', 'pointer_pty_id', SECOND_PTY_ID],
  ['an older process of this terminal', 'pointer_process_incarnation', 'an-earlier-process']
] as const)(
  'does not hold back the next wake-up for unread mail whose pointer %s took',
  async (_taker, column, value) => {
    const { db, mailbox, send, pointers } = await setUp('codex')
    try {
      await send('First')
      expect(pointers()).toBe(1)
      sqliteFor(db)
        .prepare(`UPDATE messages SET ${column} = ? WHERE to_handle = ?`)
        .run(value, mailbox)

      await send('Second')
      expect(pointers()).toBe(2)
    } finally {
      db.close()
    }
  }
)
