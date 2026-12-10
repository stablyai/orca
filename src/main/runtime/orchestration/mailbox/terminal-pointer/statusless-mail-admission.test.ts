import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import { antigravityComposerHoldsDraft } from '../../../../../shared/terminal/input/antigravity-composer'
import { StatuslessMailDiscoveryRetries } from '../../../terminal/wait/statusless-mail-admission'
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

const FIXTURES_DIR = join(__dirname, '../../../__fixtures__')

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

// Vibe's own empty composer: status rows, a rule, a lone `>`, a rule, and the ctx gauge footer.
// `title: null` omits the OSC title a restored pane's run never repeats.
function vibeComposer(statusRows: readonly string[] = [], title: string | null = 'Vibe'): string {
  const lines = [
    ...statusRows,
    `${'─'.repeat(20)} mistral-medium-3.5[medium] · accept edits ─`,
    '>',
    '─'.repeat(40),
    '← sessions · ~/repo   ctx        0/600k'
  ]
  return `\x1b[H\x1b[2J${title ? `\x1b]0;${title}\x07` : ''}\x1b[21;1H${lines.join('\r\n')}`
}

// Codex paints its own empty composer and idle header, but never repeats the idle title.
function codexComposer(statusRow = ''): string {
  const lines = [
    'openai codex (v0.158)',
    ...(statusRow ? [statusRow] : []),
    '',
    '› ask codex to do anything',
    '  ? for shortcuts'
  ]
  return `\x1b[H\x1b[2J\x1b]0;Inspect queued mail\x07\x1b[30;1H${lines.join('\r\n')}`
}

it('only admits a statusless screen its own rules read as ready', async () => {
  for (const agent of ['claude', 'codex', 'antigravity'] as const) {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-mail-admission-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: agent,
      foregroundProcess: agent === 'antigravity' ? 'agy' : agent,
      size: { cols: 80, rows: 24 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composer(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      const run = createBoundRun(db, 'Statusless terminal')
      const message = insertDirectRunMessage(db, run.id, 'Read this while idle')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)

      if (agent === 'antigravity') {
        expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
        expect(pointerCount(write)).toBe(1)
        expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
      } else {
        expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
        expect(pointerCount(write)).toBe(0)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)?.kind).toBe('unverified')
      }
    } finally {
      db.close()
    }
  }
})

it('delivers queued mail to a statusless Mistral Vibe composer that never goes quiet', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-vibe-mail-admission-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'mistral-vibe',
    foregroundProcess: 'vibe',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, vibeComposer(), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)

    const run = createBoundRun(db, 'Statusless Vibe')
    const message = insertDirectRunMessage(db, run.id, 'Read this while idle')
    // No quiet window: Vibe repaints its composer, so only its own rule can prove rest.
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(4_000)

    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    expect(pointerCount(write)).toBe(1)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
  } finally {
    db.close()
  }
})

it('holds mail for a statusless Vibe pane whose turn is still generating', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-vibe-mail-working-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'mistral-vibe',
    foregroundProcess: 'vibe',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(
      PTY_ID,
      vibeComposer(['⏵ Ran pytest', ' ⡇ Generating… (12s Esc/Ctrl+C to interrupt)']),
      1
    )
    await runtime.serializeMainTerminalBuffer(PTY_ID)

    const run = createBoundRun(db, 'Working Vibe')
    const message = insertDirectRunMessage(db, run.id, 'Do not steer a running turn')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
    expect(runtime.readTerminalMailHold(`run:${run.id}`)?.kind).toBe('unverified')
  } finally {
    db.close()
  }
})

it('does not take another agent’s ready header in the tail for a generating Vibe pane', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-vibe-foreign-ready-text-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'mistral-vibe',
    foregroundProcess: 'vibe',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    // A reused pane keeps Codex's loaded header above Vibe's generating composer.
    runtime.onPtyData(
      PTY_ID,
      vibeComposer([
        'openai codex (v0.158)',
        'model: gpt',
        'directory: /repo',
        ' ⡇ Generating… (12s Esc/Ctrl+C to interrupt)'
      ]),
      1
    )
    await runtime.serializeMainTerminalBuffer(PTY_ID)

    const run = createBoundRun(db, 'Foreign ready text')
    const message = insertDirectRunMessage(db, run.id, 'Do not steer a running turn')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
    expect(pointerCount(write)).toBe(0)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)?.kind).toBe('unverified')
  } finally {
    db.close()
  }
})

it('does not take a restored idle title for the screen a statusless Vibe pane still shows', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-vibe-idle-title-over-turn-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'mistral-vibe',
    foregroundProcess: 'vibe',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    // A restart restores the pane's persisted title; the Vibe run it hands back never repeats one.
    runtime.seedTerminalRestoreTail(PTY_ID, { lastTitle: 'claude ready' })
    runtime.onPtyData(
      PTY_ID,
      vibeComposer([' ⡇ Generating… (12s Esc/Ctrl+C to interrupt)'], null),
      1
    )
    await runtime.serializeMainTerminalBuffer(PTY_ID)

    const run = createBoundRun(db, 'Idle title over a running turn')
    const message = insertDirectRunMessage(db, run.id, 'Do not steer a running turn')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
    expect(pointerCount(write)).toBe(0)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)?.kind).toBe('unverified')
  } finally {
    db.close()
  }
})

it('delivers queued mail to a statusless Codex pane once its own quiet composer returns', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-codex-quiet-mail-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'codex',
    foregroundProcess: 'codex',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, codexComposer(), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Restored Codex pane')
    const message = insertDirectRunMessage(db, run.id, 'Read this after a restart')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    expect(pointerCount(write)).toBe(1)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
  } finally {
    db.close()
  }
})

it('holds statusless Codex mail while its composer shows a running turn', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-codex-busy-mail-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'codex',
    foregroundProcess: 'codex',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, codexComposer('• Working (12s • esc to interrupt)'), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Busy Codex pane')
    const message = insertDirectRunMessage(db, run.id, 'Do not type into a running turn')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
    expect(pointerCount(write)).toBe(0)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)?.kind).toBe('unverified')
  } finally {
    db.close()
  }
})

it('retries statusless agy mail until its own empty, quiet composer returns', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-retry-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    const run = createBoundRun(db, 'Wait for the agy composer')
    const first = insertDirectRunMessage(db, run.id, 'First mail')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)

    runtime.onPtyData(PTY_ID, composer('> draft'), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    const second = insertDirectRunMessage(db, run.id, 'Second mail')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    runtime.onPtyData(PTY_ID, composer('> Select a model', 'enter to select'), 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(first.id)?.delivered_at).toBeNull()
    expect(db.getMessageById(second.id)?.delivered_at).toBeNull()

    // No new send or status title: only the pending-mail recheck can see readiness settle.
    runtime.onPtyData(PTY_ID, composer(), 3)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    expect(pointerCount(write)).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(db.getMessageById(first.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(second.id)?.delivered_at).toEqual(expect.any(String))
    expect(pointerCount(write)).toBe(1)
    expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
  } finally {
    db.close()
  }
})

it('keeps reserved mail out of agy readiness preparation', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-reserved-mail-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, composer(), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    const run = createBoundRun(db, 'Reserved mail')
    const mail = insertDirectRunMessage(db, run.id, 'Deliver this status')
    const reserved = db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      subject: 'Reserved for another consumer',
      type: 'question',
      runId: run.id,
      deliveryContract: 'current_delivery'
    })
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE, new Set(['question']))
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(mail.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(reserved.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(pointerCount(write)).toBe(1)
    expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
  } finally {
    db.close()
  }
})

it('does not admit a retained agy ready screen until its process repaints', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-stale-screen-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, composer(), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    runtime.startReattachedOutputClock(PTY_ID)
    const run = createBoundRun(db, 'A reattached agent')
    const message = insertDirectRunMessage(db, run.id, 'Do not type into stale paint')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
    runtime.onPtyData(PTY_ID, composer(), 3)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('delivers queued mail to an idle agy terminal showing two background tasks without title status', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-bg-tasks-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.listTerminals()
    const fixture = readFileSync(
      join(FIXTURES_DIR, 'antigravity-1-4-11-ready-two-background-tasks.txt'),
      'utf8'
    )
    runtime.onPtyData(PTY_ID, `${fixture}\x1b]0;Preview servers\x07`, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Background tasks idle agy')
    const first = insertDirectRunMessage(db, run.id, 'Question with background tasks')
    const second = insertDirectRunMessage(db, run.id, 'Handoff with background tasks')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(first.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(second.id)?.delivered_at).toEqual(expect.any(String))
    expect(pointerCount(write)).toBe(1)
    expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
  } finally {
    db.close()
  }
})

it('holds queued notices while the user types or leaves an unsent draft in an agy composer', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-draft-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 120, rows: 40 }
  })
  try {
    await runtime.listTerminals()
    // Live idle agy (e.g. OSC 7501 / shell title already verified idle).
    runtime.onPtyData(PTY_ID, `\x1b]0;agy\x07${composer()}`, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Typing mid-word into agy')
    const message = insertDirectRunMessage(db, run.id, 'Do not split user typing')

    // User presses first keystroke `h` before the terminal echoes or the emulator catches up.
    runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'h')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
    expect(pointerCount(write)).toBe(0)

    // Terminal echoes `> h` (unsent draft); hold must persist past the brief typing window.
    runtime.onPtyData(
      PTY_ID,
      '\x1b[H\x1b[2J\x1b[21;1H────────────\r\n> h\r\n────────────\r\nGemini 3.8 Flash · low\x1b[22;4H',
      2
    )
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

    // Clearing the draft lets the recheck flush the queued notice cleanly.
    runtime.onPtyData(PTY_ID, composer(), 3)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('detects drafts only on captured Antigravity draft fixtures', async () => {
  const cases = [
    ['antigravity-1-4-11-draft-with-background-task.txt', true],
    ['antigravity-plan-hint-as-draft-127.txt', true],
    ['antigravity-1-4-11-ready-two-background-tasks.txt', false],
    ['antigravity-1-2-14-turn-ended.txt', false],
    ['antigravity-dialog-model-picker.txt', false]
  ] as const
  for (const [file, expected] of cases) {
    const emulator = new HeadlessEmulator({ cols: 120, rows: 40, scrollback: 200 })
    try {
      await emulator.write(readFileSync(join(FIXTURES_DIR, file), 'utf8'))
      const context = emulator.getCursorLineContext()
      expect(context ? antigravityComposerHoldsDraft(context) : false, file).toBe(expected)
    } finally {
      emulator.dispose()
    }
  }
})

it('holds statusless agy mail behind an announcement banner until dismissed', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-mail-banner-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    const banner =
      '\x1b[H\x1b[2J\x1b]0;Inspect queued mail\x07\x1b[19;1H┃ Introducing Gemini 4 Neon\r\n┃ esc to dismiss\r\n────────────\r\n>\r\n────────────\r\n? for shortcuts\x1b[22;2H'
    runtime.onPtyData(PTY_ID, banner, 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(db, 'Announcement banner hold')
    const message = insertDirectRunMessage(db, run.id, 'Wait until banner dismissed')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

    runtime.onPtyData(PTY_ID, composer(), 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('discovers manually started agy in a shell while keeping plain shells unverified', async () => {
  for (const foregroundProcess of ['zsh', 'agy'] as const) {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-manual-shell-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: null,
      foregroundProcess,
      size: { cols: 80, rows: 24 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composer(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, `Manual ${foregroundProcess}`)
      const status = insertDirectRunMessage(db, run.id, 'Deliver status')
      const reserved = db.insertMessage({
        from: 'term_worker',
        to: `run:${run.id}`,
        subject: 'Reserved question',
        type: 'question',
        runId: run.id,
        deliveryContract: 'current_delivery'
      })
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE, new Set(['question']))
      await vi.advanceTimersByTimeAsync(10_000)

      if (foregroundProcess === 'agy') {
        expect(db.getMessageById(status.id)?.delivered_at).toEqual(expect.any(String))
        expect(db.getMessageById(reserved.id)).toMatchObject({ read: 0, delivered_at: null })
        expect(pointerCount(write)).toBe(1)
      } else {
        expect(db.getMessageById(status.id)?.delivered_at).toBeNull()
        expect(pointerCount(write)).toBe(0)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)?.kind).toBe('unverified')
      }
    } finally {
      db.close()
    }
  }
})

it('retries inconclusive manual agy discovery and bounds plain-shell probes', async () => {
  vi.useFakeTimers()
  let agyReads = 0
  const agyDb = createDatabase('orca-agy-discovery-retry-')
  const agyHarness = await createRuntime(agyDb, {
    launchAgent: null,
    foregroundProcess: async () => {
      agyReads += 1
      if (agyReads === 1) {
        throw new Error('transient foreground read failure')
      }
      return 'agy'
    },
    size: { cols: 80, rows: 24 }
  })
  try {
    await agyHarness.runtime.listTerminals()
    agyHarness.runtime.onPtyData(PTY_ID, composer(), 1)
    await agyHarness.runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(agyDb, 'Inconclusive discovery recovery')
    const status = insertDirectRunMessage(agyDb, run.id, 'Deliver after retry')
    const reserved = agyDb.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      subject: 'Reserved question across discovery retry',
      type: 'question',
      runId: run.id,
      deliveryContract: 'current_delivery'
    })
    agyHarness.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE, new Set(['question']))
    await vi.advanceTimersByTimeAsync(10_000)

    // 1 failed discovery + 1 successful discovery retry + 1 pre-write foregroundShellProbe.
    expect(agyReads).toBe(3)
    expect(agyDb.getMessageById(status.id)?.delivered_at).toEqual(expect.any(String))
    expect(agyDb.getMessageById(reserved.id)).toMatchObject({ read: 0, delivered_at: null })
    expect(pointerCount(agyHarness.write)).toBe(1)
  } finally {
    agyDb.close()
  }

  let shellReads = 0
  const shellDb = createDatabase('orca-agy-discovery-bound-')
  const shellHarness = await createRuntime(shellDb, {
    launchAgent: null,
    foregroundProcess: async () => {
      shellReads += 1
      return 'zsh'
    },
    size: { cols: 80, rows: 24 }
  })
  try {
    await shellHarness.runtime.listTerminals()
    shellHarness.runtime.onPtyData(PTY_ID, composer(), 1)
    await shellHarness.runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const run = createBoundRun(shellDb, 'Plain shell discovery bound')
    insertDirectRunMessage(shellDb, run.id, 'Never deliver to plain shell')
    shellHarness.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(60_000)

    expect(shellReads).toBe(3)
    expect(pointerCount(shellHarness.write)).toBe(0)
  } finally {
    shellDb.close()
  }
})

it('preserves reserved mail across delayed rechecks after a draft clears', async () => {
  for (const mode of ['statusless', 'live-idle'] as const) {
    vi.useFakeTimers()
    const db = createDatabase(`orca-agy-reserved-draft-${mode}-`)
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 80, rows: 24 }
    })
    try {
      await runtime.listTerminals()
      const title = mode === 'live-idle' ? 'agy' : 'Inspect queued mail'
      runtime.onPtyData(PTY_ID, composer('> draft', '? for shortcuts', title), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      if (mode === 'live-idle') {
        runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'draft')
      }

      const run = createBoundRun(db, `Reserved behind draft (${mode})`)
      const status = insertDirectRunMessage(db, run.id, 'Deliver once draft clears')
      const reserved = db.insertMessage({
        from: 'term_worker',
        to: `run:${run.id}`,
        subject: 'Reserved question held behind draft',
        type: 'question',
        runId: run.id,
        deliveryContract: 'current_delivery'
      })
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE, new Set(['question']))
      await vi.advanceTimersByTimeAsync(4_000)
      expect(pointerCount(write)).toBe(0)
      expect(db.getMessageById(status.id)?.delivered_at).toBeNull()
      expect(db.getMessageById(reserved.id)?.delivered_at).toBeNull()

      // Clear the draft and let only the delayed recheck fire — reserved question must stay held.
      runtime.onPtyData(PTY_ID, composer('>', '? for shortcuts', title), 2)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(db.getMessageById(status.id)?.delivered_at).toEqual(expect.any(String))
      expect(db.getMessageById(reserved.id)).toMatchObject({ read: 0, delivered_at: null })
      expect(pointerCount(write)).toBe(1)
      expect(write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)
    } finally {
      db.close()
    }
  }
})

it('scopes delayed reservations to their own mailbox when one terminal coordinates two runs', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-agy-scoped-reservations-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: 'agy',
    size: { cols: 80, rows: 24 }
  })
  try {
    await runtime.listTerminals()
    runtime.onPtyData(PTY_ID, composer('> draft'), 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)

    const runA = createBoundRun(db, 'Run A with reserved question')
    const runB = createBoundRun(db, 'Run B with unreserved question')
    const statusA = db.insertMessage({
      from: 'term_worker_a',
      to: `run:${runA.id}`,
      subject: 'Run A status',
      type: 'status',
      runId: runA.id,
      deliveryContract: 'current_delivery'
    })
    const reservedQuestionA = db.insertMessage({
      from: 'term_worker_a',
      to: `run:${runA.id}`,
      subject: 'Run A reserved question',
      type: 'question',
      runId: runA.id,
      deliveryContract: 'current_delivery'
    })
    const unreservedQuestionB = db.insertMessage({
      from: 'term_worker_b',
      to: `run:${runB.id}`,
      subject: 'Run B unreserved question',
      type: 'question',
      runId: runB.id,
      deliveryContract: 'current_delivery'
    })

    runtime.deliverPendingMessagesForHandle(`run:${runA.id}`, new Set(['question']))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(pointerCount(write)).toBe(0)

    runtime.onPtyData(PTY_ID, composer(), 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(statusA.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(unreservedQuestionB.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(reservedQuestionA.id)).toMatchObject({ read: 0, delivered_at: null })
  } finally {
    db.close()
  }
})

it('ignores stale discovery completions after a newer attempt replaces them', () => {
  const retries = new StatuslessMailDiscoveryRetries()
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
