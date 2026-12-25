import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationMailboxPointerHolds } from './mailbox-pointer-holds'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { eraseRpcMethods, isStreamingMethod } from '../../../rpc/core'
import { ORCHESTRATION_CHECK_METHODS } from '../../../rpc/methods/orchestration/messaging/check-methods'
import {
  createDatabase,
  createRuntime,
  isMailboxPointer,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

afterEach(() => {
  vi.useRealTimers()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const WORKING = '⠋ Codex'
const IDLE = 'Codex done'
const PERMISSION = 'Codex - action required'

/** A Codex coordinator mid-turn, whose workers write to its Run. */
async function setUp() {
  vi.useFakeTimers()
  const db = createDatabase('orca-pointer-holds-')
  const hook: { row: AgentStatusIpcPayload | null; changed: (paneKey: string) => void } = {
    row: null,
    changed: () => {}
  }
  let foreground = 'codex'
  const { runtime, write } = await createRuntime(db, {
    foregroundProcess: async () => foreground,
    getPublicAgentStatusSnapshotForPane: () => (hook.row ? [hook.row] : []),
    agentHookDeps: {
      subscribeAgentStatusRowChanges: (listener) => {
        const earlier = hook.changed
        hook.changed = (paneKey) => {
          earlier(paneKey)
          listener(paneKey)
        }
        return () => {}
      }
    }
  })
  await runtime.listTerminals()
  const title = async (raw: string) => {
    runtime.onPtyData(PTY_ID, `\x1b]0;${raw}\x07`, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(1_000)
  }
  const hookTurn = async (state: 'working' | 'done', startedAt: number) => {
    hook.row = {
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
    hook.changed(PANE_KEY)
    await vi.advanceTimersByTimeAsync(1_000)
  }
  await title(WORKING)
  const run = db.createRun({
    objective: 'Coordinate',
    coordinatorHandle: TERMINAL_HANDLE,
    coordinatorPaneKey: PANE_KEY
  })
  const mailbox = `run:${run.id}`
  const send = async (type: 'status' | 'escalation' = 'status', count = 1) => {
    for (let sent = 0; sent < count; sent++) {
      db.insertMessage({ runId: run.id, from: 'term_worker', to: mailbox, subject: 'News', type })
      runtime.notifyMessageArrived(mailbox, type)
    }
    await vi.advanceTimersByTimeAsync(1_000)
  }
  const check = async () => {
    const method = eraseRpcMethods([...ORCHESTRATION_CHECK_METHODS]).find(
      ({ name }) => name === 'orchestration.check'
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error('No orchestration.check')
    }
    const params = { terminal: TERMINAL_HANDLE, terminalPaneKey: PANE_KEY }
    await method.handler(method.params?.parse(params), { runtime })
    await vi.advanceTimersByTimeAsync(1_000)
  }
  const pointers = () =>
    write.mock.calls
      .map(([, data]) => String(data))
      .filter(isMailboxPointer)
      .map((pointer) => pointer.match(/\d+/)?.[0])
  const restartAgent = async () => {
    foreground = 'zsh'
    runtime.onPtyData(PTY_ID, '\x1b]133;D;0\x07', 1)
    await vi.advanceTimersByTimeAsync(1_000)
    foreground = 'codex'
    await title('zsh')
    await title(WORKING)
  }
  /** Output that repeats no title, until Orca gives up on the working one. */
  const titleGoesStale = async () => {
    runtime.onPtyData(PTY_ID, 'thinking', 1)
    await vi.advanceTimersByTimeAsync(3_100)
  }
  const press = async (key: string) => {
    runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', key)
    await vi.advanceTimersByTimeAsync(5_000)
  }
  return {
    db,
    mailbox,
    title,
    titleGoesStale,
    hookTurn,
    send,
    check,
    restartAgent,
    press,
    pointers
  }
}

it('types one pointer per turn and one for the rest when the turn ends', async () => {
  const { db, title, send, pointers } = await setUp()
  try {
    await send()
    await send()
    await send()
    expect(pointers()).toEqual(['1'])

    await title(IDLE)
    expect(pointers()).toEqual(['1', '2'])

    // The second pointer, typed at rest, starts this turn and covers it.
    await title(WORKING)
    await send()
    expect(pointers()).toEqual(['1', '2'])
    await title(IDLE)
    expect(pointers()).toEqual(['1', '2', '1'])

    // A turn that ignored its pointer leaves nothing to cover the next one.
    await title(WORKING)
    await title(IDLE)
    await title(WORKING)
    await send()
    expect(pointers()).toEqual(['1', '2', '1', '1'])
  } finally {
    db.close()
  }
})

it('types a pointer for what a full check batch left behind, without waiting for rest', async () => {
  const { db, mailbox, send, check, pointers } = await setUp()
  try {
    await send()
    await send('status', 50)
    expect(pointers()).toEqual(['1'])

    await check()
    expect(db.getUnreadMessages(mailbox)).toHaveLength(1)
    expect(pointers()).toEqual(['1', '1'])
  } finally {
    db.close()
  }
})

it('lets an escalation past the hold and keeps holding the rest', async () => {
  const { db, send, pointers } = await setUp()
  try {
    await send()
    await send()
    await send('escalation')
    await send()
    expect(pointers()).toEqual(['1', '1'])
  } finally {
    db.close()
  }
})

it('releases held mail at a hook rest when the title never goes idle', async () => {
  const { db, hookTurn, send, pointers } = await setUp()
  try {
    await hookTurn('working', 1_000)
    await send()
    await send()
    expect(pointers()).toEqual(['1'])

    await hookTurn('done', 2_000)
    expect(pointers()).toEqual(['1', '1'])
  } finally {
    db.close()
  }
})

it('releases held mail at an idle title whose hook row still says working', async () => {
  const { db, title, hookTurn, send, pointers } = await setUp()
  try {
    await hookTurn('working', 1_000)
    await send()
    await send()
    await title(IDLE)
    expect(pointers()).toEqual(['1', '1'])
  } finally {
    db.close()
  }
})

it('takes a stale working title for a rest only when no hook reports the turn', async () => {
  const hooked = await setUp()
  try {
    await hooked.hookTurn('working', 1_000)
    await hooked.title(WORKING)
    await hooked.send()
    await hooked.send()
    await hooked.titleGoesStale()
    await hooked.send()
    expect(hooked.pointers()).toEqual(['1'])

    await hooked.hookTurn('done', 2_000)
    expect(hooked.pointers()).toEqual(['1', '2'])
  } finally {
    hooked.db.close()
  }

  const hookless = await setUp()
  try {
    await hookless.send()
    await hookless.send()
    expect(hookless.pointers()).toEqual(['1'])
    await hookless.titleGoesStale()
    expect(hookless.pointers()).toEqual(['1', '1'])
  } finally {
    hookless.db.close()
  }
})

it('takes a real idle title for a rest whatever title came before it', async () => {
  const { db, title, titleGoesStale, hookTurn, send, pointers } = await setUp()
  try {
    await hookTurn('working', 1_000)
    await title(WORKING)
    await send()
    await send()
    await titleGoesStale()
    expect(pointers()).toEqual(['1'])
    await title(IDLE)
    expect(pointers()).toEqual(['1', '1'])
    await send()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pointers()).toEqual(['1', '1', '1'])

    await hookTurn('working', 3_000)
    await title(WORKING)
    await send()
    await send()
    await title(PERMISSION)
    expect(pointers()).toEqual(['1', '1', '1'])
    await title(IDLE)
    expect(pointers()).toEqual(['1', '1', '1', '2'])
  } finally {
    db.close()
  }
})

it('releases held mail at an interrupt key when nothing reports the cancelled turn', async () => {
  const { db, mailbox, title, hookTurn, send, press, pointers } = await setUp()
  try {
    await title(IDLE)
    await hookTurn('working', 1_000)
    await send()
    await send()
    await press('\x1b[A')
    expect(pointers()).toEqual(['1'])

    await press('\x1b')
    expect(pointers()).toEqual(['1', '1'])
    expect(db.getUndeliveredUnreadMessages(mailbox)).toEqual([])

    await send()
    await send()
    await press('\x1b[99;5:3u')
    expect(pointers()).toEqual(['1', '1'])

    await press('\x1b[99;5u')
    expect(pointers()).toEqual(['1', '1', '2'])
    expect(db.getUndeliveredUnreadMessages(mailbox)).toEqual([])
  } finally {
    db.close()
  }
})

it('holds nothing for an ended turn that its hook row reports again', async () => {
  const { db, title, hookTurn, send, pointers } = await setUp()
  try {
    await hookTurn('working', 1_000)
    await title(WORKING)
    await send()
    await title(IDLE)
    await hookTurn('working', 1_000)
    await send()
    expect(pointers()).toEqual(['1', '1'])
  } finally {
    db.close()
  }
})

it('holds nothing for the next agent once the one that took the pointer exits', async () => {
  const { db, restartAgent, send, pointers } = await setUp()
  try {
    await send()
    await restartAgent()
    await send()
    expect(pointers()).toEqual(['1', '1'])
  } finally {
    db.close()
  }
})

it('keeps a replacement submitted during release of a shared mailbox', () => {
  const db = createDatabase('orca-shared-pointer-')
  try {
    const run = db.createRun({
      objective: 'Coordinate',
      coordinatorHandle: TERMINAL_HANDLE,
      coordinatorPaneKey: PANE_KEY
    })
    const mailbox = `run:${run.id}`
    const message = db.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: mailbox,
      subject: 'News',
      type: 'status'
    })
    const holds = new OrchestrationMailboxPointerHolds(
      {
        getDb: () => db,
        getRunningTurnStart: () => 1,
        resolveSubmitTarget: () => ({ processIncarnation: 'live' }),
        onTerminalInput: () => () => {}
      },
      () => holds.take('second', mailbox, [message], 'live', 1)
    )
    holds.take('first', mailbox, [message], 'live', 1)
    holds.take('second', mailbox, [message], 'old', 1)
    expect(holds.typesPastHold('first', mailbox)).toEqual(['escalation'])
    holds.mailRead(mailbox)
    expect(holds.typesPastHold('first', mailbox)).toBeUndefined()
    expect(holds.typesPastHold('second', mailbox)).toEqual(['escalation'])
    holds.mailRead(mailbox)
    holds.forgetPty('second')
    expect(holds.hasAny()).toBe(false)
  } finally {
    db.close()
  }
})
