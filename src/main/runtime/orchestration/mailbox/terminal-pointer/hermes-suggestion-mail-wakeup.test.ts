import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
  LAUNCH_TOKEN,
  PANE_KEY,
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

const READY_ROW =
  ' \x1b[38;5;173m─ \x1b[38;5;72mready\x1b[38;5;178m │ fake model │ 10/128k │ 25s │ ✓ 11s │ voice off\x1b[39m'
const BUSY_ROW =
  ' \x1b[38;5;173m─ \x1b[38;5;178m(⊙_⊙) cogitating… · 3s │ fake model │ 14s │ voice off\x1b[39m'

const promptPrefix = (prefix = '❯'): string => ` \x1b[38;5;230m\x1b[1m${prefix}\x1b[22m\x1b[39m `

function ghostSuggestionRow(text: string, prefix = '❯'): string {
  const full = `${text}  ⇥ Tab`
  const [first = '', ...rest] = [...full]
  return `${promptPrefix(prefix)}\x1b[48;5;178m\x1b[38;5;231m${first}\x1b[49m\x1b[38;5;178m${rest.join('')}\x1b[39m`
}

function typedDraftRow(text: string, prefix = '❯'): string {
  return `${promptPrefix(prefix)}\x1b[38;5;230m${text}\x1b[39m`
}

function hermesFrame(options: {
  statusbar: 'top' | 'bottom'
  composerRow: string
  statusRow?: string
  title?: string
  showCursor?: boolean
  cursorCol?: number
}): string {
  const title = options.title ?? '✓ coordinator · fake-model'
  const statusRow = options.statusRow ?? READY_ROW
  const showCursor = options.showCursor ?? false
  const row30 = options.statusbar === 'top' ? statusRow : options.composerRow
  const row31 = options.statusbar === 'top' ? options.composerRow : statusRow
  const cursorRow = options.statusbar === 'top' ? 31 : 30
  const cursorMove = showCursor ? `\x1b[${cursorRow};${options.cursorCol ?? 4}H` : '\x1b[31;1H'
  return (
    `\x1b[?1049h\x1b[${showCursor ? '?25h' : '?25l'}\x1b]2;${title}\x07` +
    `\x1b[2J\x1b[H\x1b[28;1H Worker spawned.\x1b[30;1H${row30}\x1b[31;1H${row31}${cursorMove}`
  )
}

async function hermesCoordinator(statusbar: 'top' | 'bottom' = 'top') {
  vi.useFakeTimers()
  const db = createDatabase('orca-hermes-suggestion-wakeup-')
  const hookRows: AgentStatusIpcPayload[] = []
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'hermes',
    foregroundProcess: 'hermes',
    size: { cols: 120, rows: 31 },
    getAgentStatusSnapshotForPane: (paneKey) => hookRows.filter((row) => row.paneKey === paneKey)
  })
  let sequence = 0
  const paint = async (screen: string): Promise<void> => {
    runtime.parts.ingestion.onPtyData(PTY_ID, screen, ++sequence)
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  const idleEmptyFrame = (): string =>
    hermesFrame({ statusbar, composerRow: promptPrefix(), showCursor: true, cursorCol: 4 })
  write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      runtime.parts.ingestion.onPtyData(
        PTY_ID,
        hermesFrame({
          statusbar,
          composerRow: typedDraftRow(data.trim()),
          showCursor: true,
          cursorCol: 4 + data.trim().length
        }),
        ++sequence
      )
    } else if (data === '\r') {
      runtime.parts.ingestion.onPtyData(PTY_ID, idleEmptyFrame(), ++sequence)
    }
    return true
  })
  await runtime.parts.queries.listTerminals()
  const run = createBoundRun(db, 'Hermes coordinator')
  return {
    db,
    runtime,
    write,
    hookRows,
    run,
    paint,
    idleEmptyFrame,
    sendWorkerCompletionMail: () => {
      const message = insertDirectRunMessage(db, run.id, 'Worker finished task')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      return () => db.inbox.getMessageById(message.id)?.delivered_at ?? null
    }
  }
}

it.each(['top', 'bottom'] as const)(
  'delivers worker completion mail to an idle Hermes coordinator showing a ghost suggestion (%s statusbar)',
  async (statusbar) => {
    const coord = await hermesCoordinator(statusbar)
    try {
      await coord.paint(
        hermesFrame({
          statusbar,
          composerRow: ghostSuggestionRow('Review the worker summary', 'coder ❯')
        })
      )
      const deliveredAt = coord.sendWorkerCompletionMail()

      await vi.advanceTimersByTimeAsync(5_000)
      expect(pointerCount(coord.write)).toBe(1)
      expect(deliveredAt()).toEqual(expect.any(String))
    } finally {
      coord.db.close()
    }
  }
)

it('holds delivery for user-typed text ending in ⇥ Tab and delivers once cleared', async () => {
  const coord = await hermesCoordinator('top')
  try {
    await coord.paint(
      hermesFrame({
        statusbar: 'top',
        composerRow: typedDraftRow('Review the worker summary  ⇥ Tab'),
        showCursor: true,
        cursorCol: 36
      })
    )
    const deliveredAt = coord.sendWorkerCompletionMail()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(coord.write).not.toHaveBeenCalled()
    expect(deliveredAt()).toBeNull()
    expect(coord.runtime.parts.mail.readTerminalMailHold(`run:${coord.run.id}`)).toEqual({
      kind: 'unsettled'
    })

    // Clearing the user draft restores delivery even if a real ghost suggestion appears.
    await coord.paint(
      hermesFrame({
        statusbar: 'top',
        composerRow: ghostSuggestionRow('Review the worker summary')
      })
    )
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pointerCount(coord.write)).toBe(1)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    coord.db.close()
  }
})

it('still holds delivery for ambiguous unstyled ⇥ Tab, busy status, and approval prompts', async () => {
  const coord = await hermesCoordinator('bottom')
  try {
    // 1. Ambiguous unstyled text ending in ⇥ Tab
    await coord.paint(
      hermesFrame({
        statusbar: 'bottom',
        composerRow: ' ❯ Review the worker summary  ⇥ Tab',
        showCursor: false
      })
    )
    const deliveredAt = coord.sendWorkerCompletionMail()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(coord.write).not.toHaveBeenCalled()
    expect(deliveredAt()).toBeNull()

    // 2. Busy status row (without a working title/hook)
    await coord.paint(
      hermesFrame({
        statusbar: 'bottom',
        composerRow: ghostSuggestionRow('Review the worker summary'),
        statusRow: BUSY_ROW
      })
    )
    await vi.advanceTimersByTimeAsync(5_000)
    expect(coord.write).not.toHaveBeenCalled()
    expect(deliveredAt()).toBeNull()

    // 3. Approval prompt hook (`waiting`) even if a ghost suggestion screen was last painted
    coord.runtime.parts.records.ptysById.get(PTY_ID)!.lastExplicitAgentStatus = {
      state: 'waiting',
      updatedAt: Date.now()
    }
    coord.hookRows.push({
      paneKey: PANE_KEY,
      connectionId: null,
      receivedAt: Date.now(),
      stateStartedAt: Date.now(),
      state: 'waiting',
      prompt: 'Approve shell command',
      agentType: 'hermes',
      launchToken: LAUNCH_TOKEN
    })
    await coord.paint(
      hermesFrame({
        statusbar: 'bottom',
        composerRow: ghostSuggestionRow('Review the worker summary'),
        title: '⚠ Approve shell command'
      })
    )
    await vi.advanceTimersByTimeAsync(5_000)
    expect(coord.write).not.toHaveBeenCalled()
    expect(deliveredAt()).toBeNull()
  } finally {
    coord.db.close()
  }
})

it('holds delivery while synchronized output (?2026h) or queued emulator writes lag behind the suggestion', async () => {
  const coord = await hermesCoordinator('top')
  try {
    await coord.paint(
      hermesFrame({
        statusbar: 'top',
        composerRow: ghostSuggestionRow('Review the worker summary')
      })
    )
    // Synchronized redraw open (?2026h): readCaughtUpRuled returns null even though readRuled still shows the suggestion.
    await coord.paint('\x1b[?2026h')
    const deliveredAt = coord.sendWorkerCompletionMail()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(coord.write).not.toHaveBeenCalled()
    expect(deliveredAt()).toBeNull()

    // Sequence lag (emulator outputSequence behind PTY outputSequence) also holds delivery.
    await coord.paint('\x1b[?2026l')
    const headless = coord.runtime.parts.screens.headlessTerminals.get(PTY_ID)!
    const caughtUpSeq = headless.outputSequence
    headless.outputSequence = caughtUpSeq - 1
    await vi.advanceTimersByTimeAsync(5_000)
    expect(coord.write).not.toHaveBeenCalled()
    expect(deliveredAt()).toBeNull()

    // Once caught up on the verified ghost suggestion, delivery proceeds cleanly.
    headless.outputSequence = caughtUpSeq
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pointerCount(coord.write)).toBe(1)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    coord.db.close()
  }
})
