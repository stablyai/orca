import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { StatuslessAgentDiscoveryRetries } from '../../../terminal/wait/statusless-agent-mail-readiness'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function composer(prompt = '>', footer = '? for shortcuts', title = 'Inspect queued mail'): string {
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H────────────\r\n${prompt}\r\n────────────\r\n${footer}\x1b[22;2H`
}

it('holds queued notices while the user types or leaves an unsent draft in an agy composer', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-draft-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.parts.queries.listTerminals()
    // Live idle agy (e.g. OSC 7501 / shell title already verified idle).
    runtime.parts.ingestion.onPtyData(PTY_ID, `\x1b]0;agy\x07${composer()}`, Date.now())
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Typing mid-word into agy')
    const message = insertDirectRunMessage(db, run.id, 'Do not split user typing')

    // User presses first keystroke `h` before the terminal echoes or the emulator catches up.
    runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'h')
    runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    expect(runtime.parts.mail.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
    expect(pointerCount(write)).toBe(0)

    // Terminal echoes `> h` (unsent draft); hold must persist past the brief typing window.
    runtime.parts.ingestion.onPtyData(
      PTY_ID,
      '\x1b[H\x1b[2J\x1b[21;1H────────────\r\n> h\r\n────────────\r\nGemini 3.8 Flash · low\x1b[22;4H',
      Date.now()
    )
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(runtime.parts.mail.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
    expect(pointerCount(write)).toBe(0)
    expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()

    // Clearing the draft lets the recheck flush the queued notice cleanly.
    runtime.parts.ingestion.onPtyData(PTY_ID, composer(), Date.now())
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('ignores stale discovery completions after a newer attempt replaces them', () => {
  const retries = new StatuslessAgentDiscoveryRetries()
  const firstMap = new Map([['run:a', new Set(['question'])]])
  const secondMap = new Map([['run:b', new Set(['heartbeat'])]])

  const firstToken = retries.begin(PTY_ID, true, firstMap)
  expect(firstToken).not.toBeNull()
  retries.reset(PTY_ID)
  const secondToken = retries.begin(PTY_ID, true, secondMap)
  expect(secondToken).not.toBeNull()
  expect(secondToken).not.toBe(firstToken)

  expect(retries.finish(PTY_ID, firstToken!, false)).toEqual({ stale: true })
  const outcome = retries.finish(PTY_ID, secondToken!, true)
  expect(outcome).toEqual({
    stale: false,
    shouldRetry: false,
    reservedByMailbox: new Map([['run:b', new Set(['heartbeat'])]])
  })
})

function announcementScreen(
  cardLines: readonly string[],
  prompt = '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
  title = 'agy'
): string {
  const body = [...cardLines, '────────────', prompt, '────────────', '? for shortcuts'].join(
    '\r\n'
  )
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[16;1H${body}\x1b[20;2H`
}

const AUTO_MODE_CARD = ['┃ Auto is now the default agent mode', '┃ esc to dismiss']

function escWriteCount(write: { mock: { calls: unknown[][] } }): number {
  return write.mock.calls.filter(([, payload]) => payload === '\x1b').length
}

async function createBannerRuntime(prefix: string, foregroundProcess = 'agy') {
  const db = createDatabase(prefix)
  const harness = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess,
    size: { cols: 100, rows: 24 }
  })
  await harness.runtime.parts.queries.listTerminals()
  return { db, ...harness }
}

it('does not send Esc to dismiss an announcement banner over a composer draft', async () => {
  vi.useFakeTimers()
  const { db, runtime, write } = await createBannerRuntime('orca-agy-mail-dismiss-draft-')
  try {
    runtime.parts.ingestion.onPtyData(PTY_ID, announcementScreen(AUTO_MODE_CARD, '> my draft'), 1)
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const run = createBoundRun(db, 'Banner over a draft')
    const message = insertDirectRunMessage(db, run.id, 'Deliverable while a draft is open')
    runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(6_000)

    expect(escWriteCount(write)).toBe(0)
    expect(pointerCount(write)).toBe(0)
    expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()
  } finally {
    db.close()
  }
})

it('delivers queued mail to a statusless agy terminal with running background tasks and a replacing custom statusLine', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-bg-custom-status-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.parts.queries.listTerminals()
    const rule = '─'.repeat(60)
    const screen = [
      'All done.',
      rule,
      '>',
      rule,
      '  ● [16:54:58] uv run seedv web --port 8088 running',
      '  ● [16:54:58] pnpm --dir web/ui dev --port 5173 running',
      rule,
      'Neon · High | ctx: 120K/512K',
      'quota: 20% left | resets: 1h 9m'
    ].join('\r\n')
    runtime.parts.ingestion.onPtyData(
      PTY_ID,
      `\x1b[H\x1b[2J\x1b]0;Terminal 2\x07\x1b[12;1H${screen}\x1b[14;2H`,
      1
    )
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Background tasks + custom statusLine agy')
    const message = insertDirectRunMessage(db, run.id, 'Worker done with background daemons')
    runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    expect(pointerCount(write)).toBe(1)
    expect(runtime.parts.mail.readTerminalMailHold(`run:${run.id}`)).toBeNull()
  } finally {
    db.close()
  }
})

it.each([
  { above: ['┃ esc to dismiss', '╰──────────────╯'], delivered: 0 },
  { above: ['╭──────╮', '│ done │', '╰──────╯'], delivered: 1 }
])(
  'holds statusless agy mail under a bordered dismiss card but not under a drawn box: $above',
  async ({ above, delivered }) => {
    vi.useFakeTimers()
    const { db, runtime, write } = await createBannerRuntime('orca-agy-mail-bordered-card-')
    try {
      const rule = '─'.repeat(60)
      const screen = [
        ...above,
        rule,
        '>',
        rule,
        '  ● [16:54:58] uv run seedv web --port 8088 running',
        rule,
        'Neon · High | ctx: 120K/512K'
      ]
      const promptRow = 10 + above.length + 1
      runtime.parts.ingestion.onPtyData(
        PTY_ID,
        `\x1b[H\x1b[2J\x1b]0;Terminal 2\x07\x1b[10;1H${screen.join('\r\n')}\x1b[${promptRow};2H`,
        1
      )
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      const run = createBoundRun(db, 'Row above an idle agy composer')
      insertDirectRunMessage(db, run.id, 'Queued for agy')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(write)).toBe(delivered)
    } finally {
      db.close()
    }
  }
)
