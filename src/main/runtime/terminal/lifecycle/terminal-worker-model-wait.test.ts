import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import '../../orchestration/db/contract-constants'
import '../../orchestration/db/messages/mailbox-routing-page'
import '../../orchestration/db/dispatch-row-writer'
import '../../orchestration/db/attempt-outcome-projection'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { stopReportId } from '../../orchestration/workers/turn-stops/worker-turn-stop-report'
import { WORKER_QUIET_TOOL_WAIT_MS } from '../../orchestration/workers/turn-stops/worker-model-wait-report'
import { parseRelayedMessage } from '../../orchestration/legacy-remote-home/federation-sync-message'
import type { TerminalModelWait } from '../../../agent-hooks/server/server-model-wait'
import {
  readWorkerModelWaitStall,
  workerModelWaitStallCount
} from '../../orchestration/workers/turn-stops/worker-model-wait-stalls'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import {
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import { unwrapTerminalLines } from '../wait/claude-model-wait-screen'
import { RuntimeTerminalWorkerModelWait } from './terminal-worker-model-wait'

const HANDLE = 'term_worker'
const PANE = 'tab_worker:22222222-2222-4222-8222-222222222222'
const MINUTE = 60_000
const FOOTER = '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt'
const QUIET_TOOL_SCREEN = ['⏺ Bash(pnpm build)', '  ⎿  Running…', '❯', FOOTER]

// Synthetic frames only. Each puts one sentinel where one way of picking a screen line would land,
// with no other row that could be picked instead.
type Frame = { name: string; sentinel: string; screen: readonly string[] }
const FRAMES: readonly Frame[] = [
  {
    name: 'a status row with arbitrary text after it',
    sentinel: 'SENTINEL_STATUS_SUFFIX_q4Rz',
    screen: [
      '⏺ Reading the config',
      '✻ Waiting for API response · SENTINEL_STATUS_SUFFIX_q4Rz',
      '❯',
      FOOTER
    ]
  },
  {
    name: 'a list bullet with status words, on its own',
    sentinel: 'SENTINEL_BULLET_m7Kd',
    screen: ['⏺ Notes', '* retrying SENTINEL_BULLET_m7Kd', '❯', FOOTER]
  },
  {
    name: 'an ordinary spinner with no status words',
    sentinel: 'SENTINEL_SPINNER_w2Hc',
    screen: ['⏺ Reading the config', '✻ Zigzagging… SENTINEL_SPINNER_w2Hc', '❯', FOOTER]
  },
  {
    name: 'a wrapped key tail and no spinner',
    // A key's tail wrapped onto its own row: alone it matches no credential shape.
    sentinel: 'Zq7Wx2Lp9Rt4'.repeat(4),
    screen: [
      '⏺ Bash(cat .env.local)',
      '  ⎿  ANTHROPIC_API_KEY=sk-ant-api03-',
      `     ${'Zq7Wx2Lp9Rt4'.repeat(4)}`,
      '❯',
      FOOTER
    ]
  }
]

let db: OrchestrationDb | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-11-22T12:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  db?.close()
  db = undefined
})

/** The real observer and reporter; only the pane lookups and the screen read are stubbed. */
function observer(
  store: OrchestrationDb,
  screen: readonly string[]
): RuntimeTerminalWorkerModelWait {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observer reads only the fields set here.
  return Object.assign(Object.create(RuntimeTerminalWorkerModelWait.prototype), {
    _orchestrationDb: store,
    workerTurnStopReportDeps: {
      getDb: () => store,
      isWaitingForMail: () => false,
      notify: () => {}
    },
    getTerminalHandleForPaneKey: (paneKey: string) => (paneKey === PANE ? HANDLE : null),
    resolveLeafForHandle: (handle: string) => (handle === HANDLE ? { ptyId: 'pty-1' } : null),
    // The same frame on every look: nothing is streaming.
    readLiveTerminalLogicalScreenLines: () => [...screen]
  }) as RuntimeTerminalWorkerModelWait
}

// The observer looks three times, 20 s apart, before it reports.
const LOOKS_MS = 40_000

/** Hooks went quiet 12 minutes before the report; every look is of that one stretch. */
function stalledStretch(): TerminalModelWait {
  return {
    since: Date.now() - 12 * MINUTE + LOOKS_MS,
    turnKey: 'turn-1',
    toolMaybeOpen: false,
    stillWaiting: () => true,
    toolSeenRunning: () => {},
    // No transcriptPath, so the transcript is never read: the generic wording, as before.
    firstTranscriptLook: () => true
  }
}

async function observeStalledStretch(
  watcher: RuntimeTerminalWorkerModelWait,
  wait: TerminalModelWait
): Promise<void> {
  const observed = watcher.observeWorkerModelWait(PANE, wait)
  await vi.advanceTimersByTimeAsync(LOOKS_MS)
  expect(await observed).toBe(true)
}

function quietToolStretch(): TerminalModelWait {
  let since = Date.now() - WORKER_QUIET_TOOL_WAIT_MS
  let reportedSince: number | undefined
  let clear: (() => void) | undefined
  return {
    get since() {
      return since
    },
    turnKey: 'turn-quiet',
    toolMaybeOpen: true,
    get quietReported() {
      return reportedSince === since
    },
    onQuietReported: () => {
      reportedSince = since
    },
    stillWaiting: () => true,
    toolSeenRunning: () => {
      clear?.()
      since = Date.now()
    },
    firstTranscriptLook: () => true,
    onCleared: (dispose) => {
      clear = dispose
    }
  }
}

it('skips report reads after sending a notice for an unchanged quiet tool', async () => {
  db = new OrchestrationDb(':memory:')
  const { runId, dispatchId } = localRoute(db)
  const watcher = observer(db, QUIET_TOOL_SCREEN)
  const wait = quietToolStretch()
  const reportReads = vi.spyOn(db, 'isWorkerStopRequested')

  await observeStalledStretch(watcher, wait)
  expect(reportReads).toHaveBeenCalledTimes(1)
  const stall = readWorkerModelWaitStall(dispatchId)
  expect(stall).toMatchObject({ toolName: 'tool' })

  await observeStalledStretch(watcher, wait)
  await observeStalledStretch(watcher, wait)
  expect(reportReads).toHaveBeenCalledTimes(1)
  expect(readWorkerModelWaitStall(dispatchId)).toEqual(stall)
  expect(db.getUnreadRunMailbox(runId, 100, ['escalation'])).toHaveLength(1)
})

it('clears a reported quiet tool after new output and escalates its next quiet stretch', async () => {
  db = new OrchestrationDb(':memory:')
  const { runId, dispatchId } = localRoute(db)
  const screen = [...QUIET_TOOL_SCREEN]
  const watcher = observer(db, screen)
  const wait = quietToolStretch()
  const mail = () => db?.getUnreadRunMailbox(runId, 100, ['escalation'])

  await observeStalledStretch(watcher, wait)
  expect(mail()).toHaveLength(1)
  expect(readWorkerModelWaitStall(dispatchId)).toMatchObject({ toolName: 'tool' })

  screen.splice(1, 0, '  ⎿  Compiled 100 files')
  await observeStalledStretch(watcher, wait)
  const resumedAt = Date.now()
  expect(wait.since).toBe(resumedAt)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()

  await vi.advanceTimersByTimeAsync(WORKER_QUIET_TOOL_WAIT_MS - 2 * LOOKS_MS)
  await observeStalledStretch(watcher, wait)
  expect(mail()).toHaveLength(1)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()

  await observeStalledStretch(watcher, wait)
  expect(readWorkerModelWaitStall(dispatchId)).toEqual({ since: resumedAt, toolName: 'tool' })
  expect(mail()?.map(({ id }) => id)).toContain(
    stopReportId(dispatchId, `model-tool-quiet:${wait.turnKey}:${resumedAt}`)
  )
  expect(mail()).toHaveLength(2)
})

function expectNoScreenText(text: string, sentinel: string): void {
  expect(text).not.toContain(sentinel)
  expect(text).not.toContain('Last seen')
  expect(text).not.toContain('lastSeen')
}

/** Every message this machine holds, under any id or mailbox. */
function localMailCount(store: OrchestrationDb): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COUNT(*) always returns one row with n.
  return (store.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n
}

function localRoute(store: OrchestrationDb): { runId: string; taskId: string; dispatchId: string } {
  const run = store.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = store.createTask({ spec: 'work', runId: run.id })
  const dispatch = createRootDispatch(store, task.id, HANDLE, PANE)
  return { runId: run.id, taskId: task.id, dispatchId: dispatch.id }
}

function pairedRoute(store: OrchestrationDb): { dispatchId: string; taskId: string } {
  const dispatchId = 'ctx_paired_worker'
  const taskId = 'task_paired'
  store.createRemoteDispatchAttachment({
    runId: 'run-home',
    dispatchId,
    taskId,
    homePeerFingerprint: 'home_peer',
    protocolVersion: 3,
    runtimeEpoch: 'worker_epoch',
    mutationReceipt: {
      callerFingerprint: 'home_peer',
      requestId: 'attach_paired',
      method: 'orchestration.federationAttachStart',
      payloadHash: 'attach_hash_paired'
    }
  })
  store.prepareRemoteAttachmentAuthority({
    dispatchId,
    paneKey: PANE,
    processIncarnation: 'proc-1',
    worktreeId: 'wt-1',
    terminalHandle: HANDLE,
    setupState: 'ready',
    effects: []
  })
  store.recordRemoteAttachmentStage({ dispatchId, stage: 'input_accepted', state: 'ready' })
  return { dispatchId, taskId }
}

describe('a terminal Claude worker waiting on its model', () => {
  for (const frame of FRAMES) {
    it(`tells a local Run how long it waited, with nothing from ${frame.name}`, async () => {
      db = new OrchestrationDb(':memory:')
      const { runId, taskId, dispatchId } = localRoute(db)
      expect(db.getUnreadRunMailbox(runId, 100, ['escalation'])).toHaveLength(0)
      const watcher = observer(db, frame.screen)
      const wait = stalledStretch()
      const id = stopReportId(dispatchId, `model-waiting:${wait.turnKey}:${wait.since}`)

      await observeStalledStretch(watcher, wait)

      const mail = db.getUnreadRunMailbox(runId, 100, ['escalation'])
      expect(mail).toHaveLength(1)
      const [message] = mail
      expect(message).toMatchObject({
        id,
        from_handle: HANDLE,
        type: 'escalation',
        priority: 'high'
      })
      expect(message.body).toContain(HANDLE)
      expect(message.body).toContain(taskId)
      expect(message.body).toContain('12 min')
      expectNoScreenText(message.body, frame.sentinel)
      const payload = JSON.parse(message.payload ?? '{}')
      expect(payload).toEqual({ taskId, dispatchId, handle: HANDLE, modelWait: 'waiting' })
      expectNoScreenText(message.payload ?? '', frame.sentinel)

      // The same stretch again changes nothing.
      await observeStalledStretch(watcher, wait)
      const again = db.getUnreadRunMailbox(runId, 100, ['escalation'])
      expect(again).toHaveLength(1)
      expect(again[0]).toEqual(message)
    })

    it(`relays the same notice to a paired Run home, with nothing from ${frame.name}`, async () => {
      db = new OrchestrationDb(':memory:')
      const { dispatchId, taskId } = pairedRoute(db)
      expect(db.listPendingFederationRelay(dispatchId, 'to_home')).toHaveLength(0)
      expect(localMailCount(db)).toBe(0)
      const watcher = observer(db, frame.screen)
      const wait = stalledStretch()
      const id = stopReportId(dispatchId, `model-waiting:${wait.turnKey}:${wait.since}`)

      await observeStalledStretch(watcher, wait)

      const relayed = db.listPendingFederationRelay(dispatchId, 'to_home')
      expect(relayed).toHaveLength(1)
      expect(relayed[0].message_id).toBe(id)
      // The Run home's own parser accepts it as a high-priority escalation from the worker.
      const outer = parseRelayedMessage(relayed[0].payload)
      expect(outer).toMatchObject({
        from: HANDLE,
        type: 'escalation',
        priority: 'high',
        threadId: null
      })
      expect(outer.body).toContain(HANDLE)
      expect(outer.body).toContain(taskId)
      expect(outer.body).toContain('12 min')
      expectNoScreenText(relayed[0].payload, frame.sentinel)
      expectNoScreenText(outer.body, frame.sentinel)
      const inner = JSON.parse(outer.payload ?? '{}')
      expect(inner).toEqual({ taskId, dispatchId, handle: HANDLE, modelWait: 'waiting' })
      expectNoScreenText(outer.payload ?? '', frame.sentinel)
      // A paired worker's notice goes home, not into this machine's mail.
      expect(localMailCount(db)).toBe(0)

      // The same stretch again changes nothing.
      await observeStalledStretch(watcher, wait)
      const again = db.listPendingFederationRelay(dispatchId, 'to_home')
      expect(again).toHaveLength(1)
      expect(again[0]).toEqual(relayed[0])
      expect(localMailCount(db)).toBe(0)
    })
  }
})

it('keeps a stalled pane recorded across narrow/wide resizes and repeated status reads with one escalation', async () => {
  db = new OrchestrationDb(':memory:')
  const { runId, dispatchId } = localRoute(db)
  const wideScreen = [
    '⏺ Reading the config file carefully',
    '✻ Waiting for API response · will retry in 3m 32s · check your network',
    '─'.repeat(80),
    '❯',
    '─'.repeat(80),
    FOOTER
  ]
  // Split at 55 columns so both the spinner and the footer ("esc to interrupt") wrap across lines.
  const narrowScreen = [
    '⏺ Reading the config file carefully',
    '✻ Waiting for API response · will retry in 3m 32s ·',
    'check your network',
    '─'.repeat(55),
    '❯',
    '─'.repeat(55),
    FOOTER.slice(0, 55),
    FOOTER.slice(55)
  ]
  let activeScreen: readonly string[] = wideScreen
  let screenReads = 0
  let toolSeenCalls = 0
  const watcher = Object.assign(observer(db, wideScreen), {
    readLiveTerminalLogicalScreenLines: () => {
      screenReads += 1
      return [...activeScreen]
    }
  })
  const wait = {
    ...stalledStretch(),
    toolSeenRunning: () => {
      toolSeenCalls += 1
    }
  }
  await observeStalledStretch(watcher, wait)
  const initialStall = readWorkerModelWaitStall(dispatchId)
  expect(initialStall).toBeDefined()
  expect(screenReads).toBe(3)
  expect(db.getUnreadRunMailbox(runId, 100, ['escalation'])).toHaveLength(1)

  // Narrowing, widening, and reading status repeatedly performs zero screen reads and never clears or resets the wait.
  activeScreen = narrowScreen
  for (let i = 0; i < 5; i++) {
    expect(readWorkerModelWaitStall(dispatchId)).toEqual(initialStall)
  }
  activeScreen = wideScreen
  for (let i = 0; i < 5; i++) {
    expect(readWorkerModelWaitStall(dispatchId)).toEqual(initialStall)
  }
  expect(screenReads).toBe(3)
  expect(toolSeenCalls).toBe(0)

  // Event-side rechecks across narrow and wide widths keep the same stall and send no duplicate escalation.
  activeScreen = narrowScreen
  await observeStalledStretch(watcher, wait)
  activeScreen = wideScreen
  await observeStalledStretch(watcher, wait)
  expect(readWorkerModelWaitStall(dispatchId)).toEqual(initialStall)
  expect(toolSeenCalls).toBe(0)
  expect(db.getUnreadRunMailbox(runId, 100, ['escalation'])).toHaveLength(1)
})

it('clears a terminal Claude stall only on owner teardown or event-side observer activity', async () => {
  db = new OrchestrationDb(':memory:')
  const { dispatchId } = localRoute(db)
  let screen = ['⏺ Reading the config', '✻ Zigzagging… (12m 0s)', '❯', FOOTER]
  let clearOwner: (() => void) | undefined
  let resetCount = 0
  const watcher = Object.assign(observer(db, screen), {
    readLiveTerminalLogicalScreenLines: () => [...screen]
  })
  const wait = {
    ...stalledStretch(),
    toolSeenRunning: () => {
      resetCount += 1
    },
    onCleared: (clear: () => void) => {
      clearOwner = clear
    }
  }

  // 1. Owner teardown (hook / turn end / pane retirement) clears immediately without a status read.
  const baseline = workerModelWaitStallCount()
  await observeStalledStretch(watcher, wait)
  expect(workerModelWaitStallCount()).toBe(baseline + 1)
  clearOwner?.()
  expect(workerModelWaitStallCount()).toBe(baseline)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()

  // 2. Resumed streaming reply observed across two growing looks clears the stall and resets the clock.
  await observeStalledStretch(watcher, wait)
  expect(readWorkerModelWaitStall(dispatchId)).toBeDefined()
  let look = 0
  const streamingWatcher = Object.assign(observer(db, screen), {
    readLiveTerminalLogicalScreenLines: () => {
      look += 1
      return [
        '⏺ Reading the config',
        ...(look >= 2 ? ['⏺ First streamed line'] : []),
        ...(look >= 3 ? ['⏺ Second streamed line'] : []),
        '✻ Zigzagging… (12m 30s)',
        '❯',
        FOOTER
      ]
    }
  })
  await observeStalledStretch(streamingWatcher, wait)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
  expect(resetCount).toBe(1)

  // 3. A periodic recheck seeing the turn done after a missed Stop hook clears the stall.
  screen = ['⏺ Reading the config', '✻ Zigzagging… (12m 0s)', '❯', FOOTER]
  await observeStalledStretch(watcher, wait)
  expect(readWorkerModelWaitStall(dispatchId)).toBeDefined()
  screen = ['⏺ Reading the config', '✻ Cooked for 12m 10s · done 1:31 AM', '❯', FOOTER]
  await observeStalledStretch(watcher, wait)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
  expect(resetCount).toBe(2)
})

it('keeps one escalation key across an 80 -> 32 -> 80 resize inside one observer window and handles 24/35-col done lines', async () => {
  db = new OrchestrationDb(':memory:')
  const { runId, dispatchId } = localRoute(db)
  const spinner = '✻ Zigzagging… (10m 8s · ↓ 1.2k tokens)'
  const emulator = new HeadlessEmulator({ cols: 80, rows: 20 })
  try {
    await emulator.write(`⏺ Reading the config\r\n${spinner}\r\n❯\r\n${FOOTER}\r\n`)
    const widths = [80, 32, 80]
    let lookIndex = 0
    let resetCount = 0
    let currentSince = Date.now() - 12 * MINUTE + LOOKS_MS
    const watcher = Object.assign(observer(db, []), {
      readLiveTerminalLogicalScreenLines: () => {
        const cols = widths[lookIndex] ?? 80
        lookIndex += 1
        emulator.resize(cols, 20)
        const proj = projectTerminalVisibleLines(emulator)
        return unwrapTerminalLines(proj.lines, proj.tailRows)
      }
    })
    const wait: TerminalModelWait = {
      get since() {
        return currentSince
      },
      turnKey: 'turn-resize',
      toolMaybeOpen: false,
      stillWaiting: () => true,
      toolSeenRunning: () => {
        resetCount += 1
        currentSince = Date.now()
      },
      firstTranscriptLook: () => true
    }

    await observeStalledStretch(watcher, wait)
    const initialStall = readWorkerModelWaitStall(dispatchId)
    expect(initialStall).toBeDefined()
    expect(resetCount).toBe(0)
    expect(db.getUnreadRunMailbox(runId, 100, ['escalation'])).toHaveLength(1)

    // A second observer window with another 80 -> 32 -> 80 squeeze keeps the same stall and key.
    lookIndex = 0
    await observeStalledStretch(watcher, wait)
    expect(readWorkerModelWaitStall(dispatchId)).toEqual(initialStall)
    expect(resetCount).toBe(0)
    expect(db.getUnreadRunMailbox(runId, 100, ['escalation'])).toHaveLength(1)

    // At 24 and 35 columns, a wrapped done line with a trailing shell note clears the stall.
    const doneLine = '✻ Cooked for 8m 52s · done 1:31 AM · 1 shell still running'
    for (const cols of [24, 35]) {
      const doneEmu = new HeadlessEmulator({ cols, rows: 20 })
      try {
        await doneEmu.write(`⏺ Reading the config\r\n${doneLine}\r\n❯\r\n${FOOTER}\r\n`)
        const proj = projectTerminalVisibleLines(doneEmu)
        const doneWatcher = Object.assign(observer(db, []), {
          readLiveTerminalLogicalScreenLines: () => unwrapTerminalLines(proj.lines, proj.tailRows)
        })
        await observeStalledStretch(doneWatcher, wait)
        expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
      } finally {
        doneEmu.dispose()
      }
      // Re-record a stall before the next width check.
      lookIndex = 0
      await observeStalledStretch(watcher, wait)
      expect(readWorkerModelWaitStall(dispatchId)).toBeDefined()
    }
  } finally {
    emulator.dispose()
  }
})

it('clears a recorded stall when a partial reply freezes again between observer runs and gives the next stall a new key', async () => {
  db = new OrchestrationDb(':memory:')
  const { runId, dispatchId } = localRoute(db)
  let screen = ['⏺ Reading the config', '✻ Zigzagging… (10m 8s · ↓ 1.2k tokens)', '❯', FOOTER]
  let currentSince = Date.now() - 12 * MINUTE + LOOKS_MS
  let clearOwner: (() => void) | undefined
  let resetCount = 0
  const watcher = Object.assign(observer(db, screen), {
    readLiveTerminalLogicalScreenLines: () => [...screen]
  })
  const wait: TerminalModelWait = {
    get since() {
      return currentSince
    },
    turnKey: 'turn-partial',
    toolMaybeOpen: false,
    stillWaiting: () => true,
    toolSeenRunning: () => {
      resetCount += 1
      clearOwner?.()
      clearOwner = undefined
      currentSince = Date.now()
    },
    firstTranscriptLook: () => true,
    onCleared: (clear) => {
      clearOwner = clear
    }
  }

  // First stall is recorded with baseline screen and one escalation.
  await observeStalledStretch(watcher, wait)
  const firstStall = readWorkerModelWaitStall(dispatchId)
  expect(firstStall).toBeDefined()
  const firstMail = db.getUnreadRunMailbox(runId, 100, ['escalation'])
  expect(firstMail).toHaveLength(1)

  // Between observer runs, Claude streams part of a reply and freezes again before the next check.
  screen = [
    '⏺ Reading the config',
    '⏺ Partial reply line that then froze',
    '✻ Zigzagging… (20m 8s · ↓ 1.5k tokens)',
    '❯',
    FOOTER
  ]
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  // Pure read does not mutate before the observer runs.
  expect(readWorkerModelWaitStall(dispatchId)).toEqual(firstStall)

  // Observer detects the screen changed from its stall baseline, clears the stall, and resets `since`.
  await observeStalledStretch(watcher, wait)
  expect(readWorkerModelWaitStall(dispatchId)).toBeUndefined()
  expect(resetCount).toBe(1)

  // Frozen at the new partial reply for another stretch: records a new stall with a new `since` and key.
  await vi.advanceTimersByTimeAsync(10 * MINUTE)
  await observeStalledStretch(watcher, wait)
  const secondStall = readWorkerModelWaitStall(dispatchId)
  expect(secondStall).toBeDefined()
  expect(secondStall?.since).not.toBe(firstStall?.since)
  const allMail = db.getUnreadRunMailbox(runId, 100, ['escalation'])
  expect(allMail).toHaveLength(2)
  expect(allMail[1].id).not.toBe(allMail[0].id)
})

it('keeps one stall across 80 -> 32 -> 80 resize even when earlier reply lines scroll above the 20-row viewport', async () => {
  db = new OrchestrationDb(':memory:')
  const { runId, dispatchId } = localRoute(db)
  const spinner = '✻ Zigzagging… (10m 8s · ↓ 1.2k tokens)'
  const replyLines = Array.from(
    { length: 18 },
    (_, i) => `⏺ Line ${String(i + 1).padStart(2, '0')} ${'x'.repeat(48)}`
  )
  const emulator = new HeadlessEmulator({ cols: 80, rows: 20 })
  try {
    await emulator.write(`${replyLines.join('\r\n')}\r\n${spinner}\r\n❯\r\n${FOOTER}\r\n`)
    const widths = [80, 32, 80]
    let lookIndex = 0
    let resetCount = 0
    const watcher = Object.assign(observer(db, []), {
      readLiveTerminalLogicalScreenLines: () => {
        const cols = widths[lookIndex] ?? 80
        lookIndex += 1
        emulator.resize(cols, 20)
        // Exercise both tail projection and viewport clipping (visible-only at 32 cols clips top lines).
        const proj =
          cols === 32
            ? projectTerminalVisibleLines(emulator)
            : projectTerminalTailLines(emulator, 200)
        return unwrapTerminalLines(proj.lines, proj.tailRows)
      }
    })
    const wait: TerminalModelWait = {
      ...stalledStretch(),
      turnKey: 'turn-full-pane-resize',
      toolSeenRunning: () => {
        resetCount += 1
      }
    }

    await observeStalledStretch(watcher, wait)
    const initialStall = readWorkerModelWaitStall(dispatchId)
    expect(initialStall).toBeDefined()
    expect(resetCount).toBe(0)
    expect(db.getUnreadRunMailbox(runId, 100, ['escalation'])).toHaveLength(1)

    // Second observer window with another 80 -> 32 -> 80 squeeze still keeps the same stall and key.
    lookIndex = 0
    await observeStalledStretch(watcher, wait)
    expect(readWorkerModelWaitStall(dispatchId)).toEqual(initialStall)
    expect(resetCount).toBe(0)
    expect(db.getUnreadRunMailbox(runId, 100, ['escalation'])).toHaveLength(1)
  } finally {
    emulator.dispose()
  }
})
