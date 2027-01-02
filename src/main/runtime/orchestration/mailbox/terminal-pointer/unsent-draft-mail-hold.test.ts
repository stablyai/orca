import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { rendererSerializerReadiness } from '../../../../ipc/pty/pane/serializer-state'
import { seedHeadlessTerminalFromSpawnResult } from '../../../../ipc/pty/pane/terminal-spawn-restore'
import {
  claudeTerminalHost,
  stubClaudeRows
} from '../../../../providers/foreground/process-rows.test-support'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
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

const RULE = '─'.repeat(80)
const MINUTE = 60_000

function claudeComposer(beforeCursor = '', afterCursor = ''): string {
  return (
    `\x1b[H\x1b[2J\x1b]0;✳ Claude Code\x07\x1b[21;1H${RULE}\r\n❯ ${beforeCursor}${afterCursor}\r\n` +
    `${RULE}\r\n  ? for shortcuts\x1b[22;${beforeCursor.length + 3}H`
  )
}

/** Claude's full-screen mode hides the native cursor, and paints no caret while its pane is unfocused. */
const unfocusedComposer: typeof claudeComposer = (beforeCursor, afterCursor) =>
  `\x1b[?1049h\x1b[?1004h\x1b[?25l${claudeComposer(beforeCursor, afterCursor)}`

/** The draft's last line starts with a prompt sign, as a command copied from a terminal does. */
const copiedPromptComposer: typeof claudeComposer = (beforeCursor) =>
  beforeCursor
    ? `${claudeComposer(beforeCursor).replace('❯ ', '❯ why\r\n  ❯ ')}\x1b[23;${beforeCursor.length + 5}H`
    : claudeComposer()

/** A draft taller than the box: no prompt sign, and an empty last row, as Claude Code 2.1.358 paints it. */
const scrolledComposer: typeof claudeComposer = (beforeCursor) =>
  beforeCursor
    ? unfocusedComposer(beforeCursor)
        .replace(`${RULE}\r\n❯ `, `─── ↑ 6 more ${RULE}\r\n  `)
        .replace(`\r\n${RULE}`, `\r\n\r\n─── ↓ 7 more ${RULE}`)
    : unfocusedComposer()

async function claudeWithMail(
  composer = claudeComposer,
  launchAgent: TuiAgent = 'claude',
  host: Parameters<typeof createRuntime>[1] = {}
) {
  vi.useFakeTimers()
  const db = createDatabase('orca-unsent-draft-mail-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent,
    foregroundProcess: 'claude',
    size: { cols: 160, rows: 40 },
    ...host
  })
  let sequence = 0
  const paint = async (screen: string): Promise<void> => {
    runtime.parts.ingestion.onPtyData(PTY_ID, screen, ++sequence)
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      runtime.parts.ingestion.onPtyData(PTY_ID, composer(data.trim()), ++sequence)
    } else if (data === '\r') {
      runtime.parts.ingestion.onPtyData(PTY_ID, composer(), ++sequence)
    }
    return true
  })
  await runtime.parts.queries.listTerminals()
  await paint(composer())
  await vi.advanceTimersByTimeAsync(4_000)
  const run = createBoundRun(db, 'Unsent draft')
  return {
    db,
    runtime,
    write,
    paint,
    sendMail: () => {
      const message = insertDirectRunMessage(db, run.id, 'Worker finished')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      return () => db.inbox.getMessageById(message.id)?.delivered_at ?? null
    }
  }
}

it('drops an unused screen before the next process prints ahead of its reply', async () => {
  const db = createDatabase('orca-mail-reattach-')
  try {
    const { runtime } = await createRuntime(db, { headless: true, launchAgent: 'claude' })
    const { ptyHost, screens, ingestion } = runtime.parts
    ptyHost.setPtyController({
      ...ptyHost.ptyController!,
      attach: async (id) => {
        screens.headlessRetention.attachScreens.set(id, {
          data: 'old draft',
          cols: 80,
          rows: 24,
          connection: 1
        })
        return false
      }
    })
    ptyHost.mainDaemonAttachments.forget(PTY_ID)
    ptyHost.mainDaemonAttachments.ensure(PTY_ID)
    expect(await ptyHost.mainDaemonAttachments.pending(PTY_ID)).toBe(false)
    ingestion.onPtyData(PTY_ID, 'new', 1)
    screens.synchronizePtyOutputSequenceFromProvider(
      PTY_ID,
      { generation: 'reset', value: 0, connection: 2 },
      0
    )
    await screens.headlessTerminals.get(PTY_ID)!.writeChain
    expect(
      screens.terminalScreens.caughtUpModel(PTY_ID)?.emulator.getVisibleLines()[0].trimEnd()
    ).toBe('new')
  } finally {
    db.close()
  }
})

it('drops an unused attach screen when the window serializer is ready', async () => {
  const db = createDatabase('orca-mail-reattach-')
  try {
    const { runtime } = await createRuntime(db, { headless: true, launchAgent: 'claude' })
    const { screens } = runtime.parts
    const { attachScreens } = screens.headlessRetention
    const data = claudeComposer('unsent draft')
    attachScreens.set(PTY_ID, { data, cols: 80, rows: 40, connection: 1 })
    rendererSerializerReadiness.markReady(PTY_ID)

    seedHeadlessTerminalFromSpawnResult(screens, { id: PTY_ID, isReattach: true, snapshot: data })

    expect(attachScreens.has(PTY_ID)).toBe(false)
  } finally {
    rendererSerializerReadiness.clear(PTY_ID)
    db.close()
  }
})

it('keeps mail out of an unsent draft when the first output after restart announces idle', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-mail-restart-')
  try {
    const size = { cols: 160, rows: 40 }
    const { runtime, write } = await createRuntime(db, {
      headless: true,
      launchAgent: 'claude',
      size
    })
    const { ptyHost, screens, ingestion, mail } = runtime.parts
    const run = createBoundRun(db, 'Restart')
    insertDirectRunMessage(db, run.id, 'Worker finished')
    const data = claudeComposer('do not deploy unless ')
    const attachReply = Promise.withResolvers<void>()
    ptyHost.setPtyController({
      ...ptyHost.ptyController!,
      attach: async (id) => {
        screens.headlessRetention.attachScreens.set(id, { data, ...size, connection: 1 })
        ingestion.onPtyData(id, '\x1b7\x1b[19;1HFinished\x1b8\x1b]0;✳ Claude Code\x07', 1)
        await attachReply.promise
        screens.synchronizePtyOutputSequenceFromProvider(
          id,
          { generation: 'continued', value: data.length, connection: 1 },
          0
        )
        screens.seedHeadlessTerminal(id, data, size)
        return true
      }
    })
    ptyHost.mainDaemonAttachments.forget(PTY_ID)
    ptyHost.mainDaemonAttachments.ensure(PTY_ID)
    const attachment = ptyHost.mainDaemonAttachments.pending(PTY_ID)
    try {
      await vi.advanceTimersByTimeAsync(5_000)
      mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(write).not.toHaveBeenCalled()
    } finally {
      attachReply.resolve()
      await attachment
    }
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(write).not.toHaveBeenCalled()
    const lines = screens.headlessTerminals.get(PTY_ID)?.emulator.getVisibleLines() ?? []
    expect(lines.join('\n')).toContain('do not deploy unless ')
    ingestion.onPtyData(PTY_ID, claudeComposer(), 2)
    await screens.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
  } finally {
    db.close()
  }
})

it.each([
  { box: 'focused', composer: claudeComposer },
  { box: 'full-screen, unfocused', composer: unfocusedComposer },
  { box: 'scrolled', composer: scrolledComposer },
  { box: 'copied-prompt', composer: copiedPromptComposer }
])('never submits a draft left unsent in a $box box, however old', async ({ composer }) => {
  const claude = await claudeWithMail(composer)
  const facts = claude.runtime.parts.records.terminalRunFacts
  try {
    // Left by earlier mail: a draft that can't be read must not pass for it.
    facts.noteTypedMailNotice(PTY_ID, 'You have 1 message.')
    facts.recordInput(PTY_ID, 'driving', 'do not deploy unless ')
    await claude.paint(composer('do not deploy unless '))
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(45 * MINUTE)
    expect(claude.write).not.toHaveBeenCalled()
    expect(deliveredAt()).toBeNull()

    await claude.paint(composer())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(claude.write)).toBe(1)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})

it('never submits a draft the person left unsent before Orca quit, however long ago', async () => {
  const last = await createRuntime(null, { launchAgent: 'claude' })
  const { output, records, screens } = last.runtime.parts
  screens.synchronizePtyOutputSequenceFromProvider(PTY_ID, { generation: 'reset', value: 0 }, 0)
  records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'do not deploy unless ')
  await output.saveReattachedPaintLedger()

  const claude = await claudeWithMail()
  try {
    const restoredAt = Date.now()
    await claude.runtime.parts.output.restorePersonTyping()
    // Idle sleep and account switches end the process, and the draft with it, unless this is recent.
    const { lastInputAt } = claude.runtime.parts.views.getTerminalAttention(PTY_ID)
    expect(lastInputAt).toBeGreaterThanOrEqual(restoredAt)
    await claude.paint(claudeComposer('do not deploy unless '))
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(45 * MINUTE)
    expect(claude.write).not.toHaveBeenCalled()
    expect(deliveredAt()).toBeNull()

    await claude.paint(claudeComposer())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(claude.write)).toBe(1)
  } finally {
    claude.db.close()
  }
})

it('does not hold mail for an undimmed suggestion in an unfocused full-screen box', async () => {
  const claude = await claudeWithMail(unfocusedComposer)
  try {
    claude.runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'fix the build\r')
    await claude.paint(unfocusedComposer('', 'run the tests'))
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})

// The last rows as Claude Code 2.1.358 paints them.
it.each<{ shown: string; agent?: TuiAgent; rows: string[] }>([
  {
    shown: "an Agent Teams Claude's rewind menu",
    agent: 'claude-agent-teams',
    rows: [
      '  ❯ 1. Restore code and conversation',
      '    2. Never mind',
      '  enter to confirm · esc to',
      '  go back'
    ]
  },
  {
    shown: "a running turn's transcript",
    rows: [
      '● Running the tests',
      RULE,
      '  working · Showing detailed transcript · ctrl+o to toggle'
    ]
  },
  {
    shown: 'a search of earlier prompts',
    rows: [RULE, '❯ ', RULE, '  search prompts:   ⏵⏵ bypass permissions on (shift+tab to cycle)']
  }
])('never types mail into $shown, and delivers once it closes', async ({ agent, rows }) => {
  const claude = await claudeWithMail(claudeComposer, agent)
  try {
    await claude.paint(`\x1b[H\x1b[2J${rows.join('\r\n')}`)
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(45 * MINUTE)
    expect(claude.write).not.toHaveBeenCalled()

    await claude.paint(claudeComposer())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(claude.write)).toBe(1)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})

/** Claude Code 2.1.354 during dictation. The box is empty until Claude hears the first words. */
const dictationComposer = (indicator: string): string =>
  `\x1b[?1049h\x1b[?1004h\x1b[?25l${claudeComposer()}\x1b[20;${80 - indicator.length}H${indicator}` +
  `\x1b[22;3H\x1b[38;2;224;189;82m\u2582\x1b[m\x1b[3G`

it.each(['● REC · tap to send', 'listening…', 'Transcribing…'])(
  'never types mail into an empty box under "%s", and sends one notice for all of it after',
  async (indicator) => {
    const claude = await claudeWithMail()
    const facts = claude.runtime.parts.records.terminalRunFacts
    try {
      facts.recordInput(PTY_ID, 'driving', ' ')
      await claude.paint(dictationComposer(indicator))
      const deliveredAt = [claude.sendMail(), claude.sendMail()]

      await vi.advanceTimersByTimeAsync(9 * MINUTE)
      expect(claude.write).not.toHaveBeenCalled()

      await claude.paint(claudeComposer())
      await vi.advanceTimersByTimeAsync(10_000)
      expect(pointerCount(claude.write)).toBe(1)
      expect(deliveredAt.map((read) => read())).toEqual([expect.any(String), expect.any(String)])
    } finally {
      claude.db.close()
    }
  }
)

it('delivers under a dictation indicator older than any recording Claude allows', async () => {
  const claude = await claudeWithMail()
  try {
    claude.runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', ' ')
    await claude.paint(dictationComposer('● REC · tap to send'))
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(9 * MINUTE)
    expect(deliveredAt()).toBeNull()
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})

// On a loaded machine: each look at the processes takes longer than the editor's own repaints.
it.each([
  { opened: 'before the mail came', typed: 0 },
  { opened: 'over a notice waiting for its Enter', typed: 1 }
])(
  'never types into an editor the person opened from Claude $opened, and delivers once it closes',
  async ({ typed }) => {
    const claude = await claudeWithMail(claudeComposer, 'claude', { isWsl: false })
    const { ptyHost, records } = claude.runtime.parts
    ptyHost.setPtyController({
      ...ptyHost.ptyController!,
      ...claudeTerminalHost(PTY_ID, 'mailbox-incarnation')
    })
    const paintEditor = () =>
      claude.paint('\x1b[?1049h\x1b[H\x1b[2Jplease review the login page\r\n~\x1b[H')
    try {
      stubClaudeRows()
      const early = typed > 0 ? claude.sendMail() : null
      await vi.advanceTimersByTimeAsync(150)
      records.terminalRunFacts.recordInput(PTY_ID, 'driving', '\x07')
      stubClaudeRows('open', 1_500)
      await paintEditor()
      const repaints = setInterval(paintEditor, 1_000)
      const deliveredAt = early ?? claude.sendMail()

      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      expect(claude.write).toHaveBeenCalledTimes(typed)
      expect(deliveredAt()).toBeNull()

      clearInterval(repaints)
      const notice = String(claude.write.mock.calls[0]?.[1] ?? '').trim()
      stubClaudeRows()
      await claude.paint(`\x1b[?1049l${claudeComposer(notice)}`)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(pointerCount(claude.write)).toBe(1)
      expect(deliveredAt()).toEqual(expect.any(String))
    } finally {
      claude.db.close()
    }
  }
)

it("delivers at a usage limit, whose notice offers Esc under Claude's live input box", async () => {
  const claude = await claudeWithMail()
  try {
    await claude.paint(
      claudeComposer().replace(
        '  ? for shortcuts',
        '    Continuing automatically at 5:46pm · esc to cancel'
      )
    )
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})

it.each([
  { shown: 'an undimmed suggestion', before: '', after: 'run the tests' },
  { shown: 'text Orca typed last', before: 'Read your brief', after: '', writer: 'orchestration' },
  { shown: "Orca's own notice", before: 'You have 1 message.', after: '', writer: 'notice' }
])('still delivers after ten minutes over $shown', async ({ before, after, writer }) => {
  const claude = await claudeWithMail()
  const facts = claude.runtime.parts.records.terminalRunFacts
  try {
    facts.recordInput(PTY_ID, 'driving', 'fix the build\r')
    if (writer === 'orchestration') {
      facts.recordInput(PTY_ID, 'orchestration', before, Date.now() + 1)
    } else if (writer === 'notice') {
      facts.noteTypedMailNotice(PTY_ID, before)
    }
    await claude.paint(claudeComposer(before, after))
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(9 * MINUTE)
    expect(pointerCount(claude.write)).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})

it('never types mail into a shell-mode box, whose typing it may not have seen', async () => {
  const claude = await claudeWithMail()
  try {
    await claude.paint(claudeComposer().replace('❯ ', '!\u00a0'))
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(45 * MINUTE)
    expect(claude.write).not.toHaveBeenCalled()

    await claude.paint(claudeComposer())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})
