import { expect, it, vi } from 'vitest'
import {
  recordTerminalLaunchMetadata,
  resolveTerminalLaunchResult
} from '../launch/terminal-launch-result'
import {
  observeTerminalCommandPaint,
  waitForExplicitTerminalStartupPaint,
  type TerminalCommandPaintRecord
} from '../input/terminal-command-paint-record'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'
import { TerminalLineRing } from '../output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { RuntimeTerminalIdlePolls } from './terminal-idle-polls'
import { RuntimeTerminalWait } from './terminal-wait'
import { RuntimeTerminalWaiterRegistry } from './terminal-waiter-registry'

const START = '\x1b]133;C\x07'
const FINISH = '\x1b]133;D;0\x07'

it.each([
  { scenario: 'markerless silent startup', initial: [], beforeRegistration: false },
  {
    scenario: 'profile banner before the command marker',
    initial: ['Profile ready', START],
    beforeRegistration: false
  },
  {
    scenario: 'profile banner and command marker before registration',
    initial: ['Profile ready', START],
    beforeRegistration: true
  },
  {
    scenario: 'profile banner coalesced with the marker',
    initial: [`Profile ready${START}`],
    beforeRegistration: false
  }
])('waits for visible program output after $scenario', async ({ initial, beforeRegistration }) => {
  vi.useFakeTimers()
  const waiters = new RuntimeTerminalWaiterRegistry()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fresh connected pane has no reports, title, paint or owner bindings.
  const pty = {
    ptyId: 'fresh-command',
    connected: true,
    incarnationId: null,
    lastExitCode: null,
    lastAgentStatus: null,
    lastOscTitle: null,
    lastOutputAt: null,
    tailBuffer: new TerminalLineRing(),
    tailPartialLine: '',
    tailPreview: ''
  } as RuntimePtyWorktreeRecord
  const feed = (data: string) => {
    pty.lastOutputAt = Date.now()
    observeTerminalCommandPaint(pty, data, normalizeTerminalChunk(data).text, pty.lastOutputAt)
  }
  if (beforeRegistration) {
    initial.forEach(feed)
  }
  const spawned = { id: pty.ptyId }
  recordTerminalLaunchMetadata(pty, spawned, resolveTerminalLaunchResult(spawned, {}), 'test-app')
  if (!beforeRegistration) {
    initial.forEach(feed)
  }
  const source = {
    quiescenceMs: 10,
    getPaneAgent: () => null,
    getAdoptedPtyIdleStatus: () => null,
    getFirstPartyAgentStatus: () => null,
    readScreenLines: () => null
  }
  const polls = new RuntimeTerminalIdlePolls({
    ...source,
    intervalMs: 10,
    getForegroundProcess: async () => 'test-app',
    // Markerless shells haven't supplied attributed paint information.
    hasCommandPainted: () => true,
    readVisibleScreen: () => null,
    resolve: (waiter, result) => waiters.resolve(waiter, result)
  })
  const wait = new RuntimeTerminalWait(
    {
      ...source,
      getTerminalPty: () => ({ pty }),
      exitUnsettled: () => false,
      startVisibleReadProbe: () => {}
    },
    waiters,
    polls
  )
  let settled: Awaited<ReturnType<RuntimeTerminalWait['wait']>> | undefined
  const result = wait.wait('fixture', { condition: 'tui-idle', timeoutMs: 1000 }).then((value) => {
    settled = value
  })
  try {
    await vi.advanceTimersByTimeAsync(100)
    expect(settled).toBeUndefined()
    feed('\x07')
    await vi.advanceTimersByTimeAsync(100)
    expect(settled).toBeUndefined()
    feed('Ready')
    await vi.advanceTimersByTimeAsync(100)
    expect(settled).toMatchObject({ satisfied: true })
    await result
  } finally {
    // Drive/clean any remaining poll/timeout on an assertion failure.
    waiters.rejectPty(pty.ptyId, 'fixture-stop')
    await result.catch(() => {})
    vi.useRealTimers()
  }
})

it.each([
  { suffix: 'Ready', awaitsPaint: false },
  { suffix: `Ready${FINISH}Shell prompt`, awaitsPaint: false },
  { suffix: `${FINISH}Shell prompt`, awaitsPaint: true }
])('only uses paint inside the marked command span: $suffix', ({ suffix, awaitsPaint }) => {
  const record: TerminalCommandPaintRecord = {}
  const data = `Profile ready${START}${suffix}`
  observeTerminalCommandPaint(record, data, normalizeTerminalChunk(data).text, 100)
  waitForExplicitTerminalStartupPaint(record)
  expect(record.commandPaint?.awaitingExplicitStartupPaint).toBe(awaitsPaint)
})

it('uses command paint in the chunk that completes a split start marker', () => {
  const record: TerminalCommandPaintRecord = {}
  const first = `Profile ready${START.slice(0, -1)}`
  const parsed = normalizeTerminalChunk(first)
  observeTerminalCommandPaint(record, first, parsed.text, 100)
  const second = `${START.slice(-1)}Ready`
  observeTerminalCommandPaint(
    record,
    second,
    normalizeTerminalChunk(second, parsed.pendingAnsi).text,
    150
  )

  waitForExplicitTerminalStartupPaint(record)
  expect(record.commandPaint?.awaitingExplicitStartupPaint).toBe(false)
})

it.each([
  {
    label: 'only a split ANSI sequence before command finish',
    chunks: [`${START}\x1b[31`, `m${FINISH}`],
    awaiting: true
  },
  {
    label: 'visible output from a second command in the same read',
    chunks: [`${START}${FINISH}${START}Ready`],
    awaiting: false
  },
  {
    label: 'only a shell prompt after finish before a second command',
    chunks: [`${START}${FINISH}shell prompt${START}`],
    awaiting: true
  },
  {
    label: 'control-only spans split at different boundaries',
    chunks: [`${START}\x1b[31`, `m${FINISH}${START}\x1b[0`, 'm'],
    awaiting: true
  }
])('attributes startup paint correctly with $label', ({ chunks, awaiting }) => {
  const record: TerminalCommandPaintRecord = {}
  let pendingAnsi = ''
  for (const bytes of chunks) {
    const normalized = normalizeTerminalChunk(bytes, pendingAnsi)
    observeTerminalCommandPaint(record, bytes, normalized.text, 100, pendingAnsi)
    pendingAnsi = normalized.pendingAnsi
  }
  waitForExplicitTerminalStartupPaint(record)
  expect(record.commandPaint?.awaitingExplicitStartupPaint).toBe(awaiting)
})
