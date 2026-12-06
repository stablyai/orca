import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import type { StructuredAgentSessionRestartCut } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { SELF_WAKE_FALLBACK_MS } from './chat-worker-background-wake'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'
import {
  MINUTE,
  QuietWaitHost,
  TURN_END,
  TURN_START,
  heldRow
} from './worker-quiet-wait.test-fixture'

const SESSION = createOrcaSessionId(() => '66666666-6666-4666-8666-666666666666')
const CHAT_PANE = chatPaneKey(SESSION)
// Its agent usually wakes itself when its tasks end; Orca saves a fallback wake in case it does not.
const AGENT = 'opencode'
const RESTARTED_AT = TURN_END + 30 * MINUTE
const BOUND = RESTARTED_AT + 10 * MINUTE
// An early notice waits out a restored wait's 30-second settle.
const NOTICED_AT = BOUND + 30_000
const NO_OFFERS = Promise.resolve(new Map<string, StructuredAgentSessionRestartCut>())

/** The chat's row: its lead's turn at `lead`, else idle on the turn end, its task still running
 *  (`held`) or ended (`done`). */
function chatRow(phase: 'held' | 'done' | { lead: number }): AgentStatusIpcPayload {
  const row = heldRow(TURN_END, {
    paneKey: CHAT_PANE,
    tabId: structuredAgentSessionTabId(SESSION),
    structuredHost: 'owned',
    agentType: AGENT,
    backgroundCommands: ['./rig/soak.sh 3']
  })
  if (phase === 'held') {
    return row
  }
  if (phase === 'done') {
    return { ...row, state: 'done', workingMode: undefined }
  }
  return {
    ...row,
    workingMode: undefined,
    backgroundCommands: undefined,
    mainAgent: { state: 'working', stateStartedAt: phase.lead }
  }
}

describe('the restart’s early recovery of a chat worker’s wait', () => {
  let host: QuietWaitHost
  let dispatchId: string

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TURN_START)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    host = new QuietWaitHost()
    dispatchId = host.db.createDispatchContext({
      taskId: host.db.createTask({ spec: 'soak the rig', runId: host.runId }).id,
      assigneeHandle: formatOrcaSessionAddress(SESSION),
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
  })

  afterEach(() => {
    host.close()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  /** The chat's turn ends in its wait, and Orca quits; with `tasksEnded`, after its task ended and
   *  its fallback wake was saved, before that wake was due. */
  function waitThenQuit(tasksEnded: boolean): void {
    const orca = host.startOrca()
    observeChatWorkerWorking(SESSION, host.deps())
    host.post(orca, chatRow({ lead: TURN_START }), { from: 'done', to: 'working' })
    vi.setSystemTime(TURN_END)
    host.post(orca, chatRow('held'))
    if (tasksEnded) {
      vi.setSystemTime(TURN_END + 5 * MINUTE)
      host.post(orca, chatRow('done'), { from: 'working', to: 'done' })
    }
    host.timers.forEach((t) => (t.cancelled = true))
    expect(readWorkerPresence(host.db, dispatchId)?.fence).toBe(
      tasksEnded ? `background-fallback:${TURN_END}` : `background:${TURN_END}`
    )
  }

  function restartAfter(prerequisite: Promise<unknown>, row: AgentStatusIpcPayload | null = null) {
    vi.setSystemTime(RESTARTED_AT)
    return host.restartAfter(
      prerequisite,
      { [CHAT_PANE]: row },
      {
        cutByLastRun: new Set(),
        lineageRoot: (sessionId) => sessionId,
        open: () => Promise.resolve(),
        lastOutput: () => undefined,
        offeredCuts: () => NO_OFFERS,
        cutOf: () => Promise.resolve(null)
      }
    )
  }

  const workerMail = () =>
    host.db.db
      .prepare('SELECT from_handle FROM messages WHERE to_handle = ? ORDER BY sequence')
      .all(`dispatch:${dispatchId}`)
      .map((m) => String(m.from_handle))

  it('tells the coordinator at the bound, and queues no wake, while a prerequisite stalls', () => {
    waitThenQuit(true)
    void restartAfter(new Promise(() => {}))
    host.advanceTo(BOUND)
    host.advanceTo(NOTICED_AT - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(NOTICED_AT)
    expect(host.quietNotices()).toHaveLength(1)
    host.advanceTo(TURN_END + 180 * MINUTE)
    expect(workerMail()).toEqual([])
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('wakes the worker from the sweep once the prerequisite settles, its notice sent once', async () => {
    waitThenQuit(true)
    let settle: () => void = () => {}
    const restarting = restartAfter(new Promise<void>((resolve) => (settle = resolve)))
    host.advanceTo(BOUND)
    host.advanceTo(NOTICED_AT)
    host.advanceTo(BOUND + MINUTE)
    expect(workerMail()).toEqual([])
    settle()
    await restarting
    host.advanceTo(BOUND + MINUTE + SELF_WAKE_FALLBACK_MS)
    expect(workerMail()).toEqual([BACKGROUND_WAKE_SENDER])
    host.advanceTo(TURN_END + 180 * MINUTE)
    expect(workerMail()).toEqual([BACKGROUND_WAKE_SENDER])
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('leaves the wait to the wake the sweep re-arms when it runs before the early notice', async () => {
    waitThenQuit(true)
    let settle: () => void = () => {}
    const restarting = restartAfter(new Promise<void>((resolve) => (settle = resolve)))
    host.advanceTo(BOUND)
    host.advanceTo(BOUND + 10_000)
    settle()
    await restarting
    host.advanceTo(TURN_END + 180 * MINUTE)
    expect(workerMail()).toEqual([BACKGROUND_WAKE_SENDER])
    expect(host.quietNotices()).toEqual([])
  })

  it('sends no worker mail and no second notice for a chat continued after the bound', async () => {
    waitThenQuit(true)
    let settle: () => void = () => {}
    const restarting = restartAfter(new Promise<void>((resolve) => (settle = resolve)))
    host.advanceTo(BOUND)
    host.advanceTo(NOTICED_AT)
    expect(host.quietNotices()).toHaveLength(1)
    // The restart continues the chat: its next turn starts.
    vi.setSystemTime(BOUND + MINUTE)
    observeChatWorkerWorking(SESSION, host.deps())
    host.rows.set(CHAT_PANE, chatRow({ lead: BOUND + MINUTE }))
    settle()
    await restarting
    host.advanceTo(TURN_END + 180 * MINUTE)
    expect(workerMail()).toEqual([])
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('does not track a wait the chat’s row shows, so its tasks ending wakes no one', () => {
    waitThenQuit(false)
    void restartAfter(new Promise(() => {}), chatRow('held'))
    host.advanceTo(BOUND)
    host.advanceTo(NOTICED_AT)
    expect(host.quietNotices()).toHaveLength(1)
    // Its task ends with the chat idle, while the prerequisite still stalls.
    vi.setSystemTime(BOUND + MINUTE)
    const orca = host.current
    if (!orca) {
      throw new Error('the restarted Orca must exist')
    }
    host.post(orca, chatRow('done'), { from: 'working', to: 'done' })
    host.advanceTo(TURN_END + 180 * MINUTE)
    expect(workerMail()).toEqual([])
    expect(host.quietNotices()).toHaveLength(1)
  })
})
