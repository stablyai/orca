import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { PtyRuntimeControllerDeps } from '../../../../ipc/pty/runtime/controller-deps'
import { attachPtyFromRuntimeController } from '../../../../ipc/pty/runtime/operations'
import {
  canProvideAuthoritativeBufferSnapshotFromRuntimeController,
  serializeProviderBufferFromRuntimeController
} from '../../../../ipc/pty/runtime/provider-buffer-snapshot'
import type { IPtyProvider } from '../../../../providers/pty/provider-contract'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../../providers/pty/registry'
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

async function claudeWithMail(composer = claudeComposer, launchAgent: TuiAgent = 'claude') {
  vi.useFakeTimers()
  const db = createDatabase('orca-unsent-draft-mail-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent,
    foregroundProcess: 'claude',
    size: { cols: 160, rows: 40 }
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

it.each([
  { box: 'focused', composer: claudeComposer },
  { box: 'full-screen, unfocused', composer: unfocusedComposer }
])('never submits a draft left unsent in a $box box, however old', async ({ composer }) => {
  const claude = await claudeWithMail(composer)
  try {
    claude.runtime.parts.records.terminalRunFacts.recordInput(
      PTY_ID,
      'driving',
      'do not deploy unless '
    )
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

it('never submits a draft whose agent printed while a restarted Orca was reattaching it', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-unsent-draft-reattach-')
  const size = { cols: 160, rows: 40 }
  const { runtime, write } = await createRuntime(db, {
    headless: true,
    launchAgent: 'claude',
    size
  })
  const { ingestion, mail, ptyHost, screens } = runtime.parts
  const daemonScreen = claudeComposer('do not deploy unless ')
  const printed = '\x1b]0;⠂ Claude Code\x07\x1b7\x1b[19;1H✻ Working…\x1b8'
  const daemon = {
    attach: async () => {
      // An agent at work prints before the daemon's answer gets here.
      ingestion.onPtyData(PTY_ID, printed, 1)
      await vi.advanceTimersByTimeAsync(100)
      return {
        id: PTY_ID,
        isReattach: true,
        snapshot: daemonScreen,
        snapshotCols: size.cols,
        snapshotRows: size.rows,
        providerSequence: { value: daemonScreen.length, generation: 'continued' }
      }
    },
    canProvideAuthoritativeBufferSnapshot: () => true,
    getBufferSnapshot: async () => ({
      data: daemonScreen + printed,
      ...size,
      seq: daemonScreen.length + printed.length,
      source: 'headless'
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an attach reads only the runtime.
  const deps = { runtime } as unknown as PtyRuntimeControllerDeps
  const previousProvider = getLocalPtyProvider()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reattach calls only these.
  setLocalPtyProvider(daemon as unknown as IPtyProvider)
  try {
    const run = createBoundRun(db, 'Unsent draft')
    insertDirectRunMessage(db, run.id, 'Worker finished')
    ptyHost.setPtyController({
      ...ptyHost.ptyController!,
      attach: (id) => attachPtyFromRuntimeController(deps, id),
      canProvideAuthoritativeBufferSnapshot:
        canProvideAuthoritativeBufferSnapshotFromRuntimeController,
      serializeProviderBuffer: serializeProviderBufferFromRuntimeController
    })
    ptyHost.mainDaemonAttachments.forget(PTY_ID)
    ptyHost.mainDaemonAttachments.ensure(PTY_ID)
    await vi.advanceTimersByTimeAsync(5_000)
    mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(write).not.toHaveBeenCalled()

    ingestion.onPtyData(PTY_ID, claudeComposer(), 2)
    await screens.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
  } finally {
    setLocalPtyProvider(previousProvider)
    db.close()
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
