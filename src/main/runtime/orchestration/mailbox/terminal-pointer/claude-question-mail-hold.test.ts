import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeTerminalProjection } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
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
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(80)
// Captured from Claude Code 2.1.341.
const QUESTION_BOX = [
  RULE,
  '  Ask · Color',
  '  Which color do you prefer?',
  '  ❯ 1. Red',
  '       A warm, bold color often tied to energy and passion.',
  '    2. Blue',
  '       A cool, calm color often tied to trust and stability.',
  '    3. Type something else',
  '  ↑/↓ to navigate · enter to select · esc to cancel'
]
const COMPOSER = [RULE, '❯ ', RULE]

function paint(lines: readonly string[]): string {
  return `\x1b[H\x1b[2J\x1b]0;✳ Claude Code\x07\x1b[20;1H${lines.join('\r\n')}`
}

describe('Claude question box mail hold', () => {
  it.each([1, 11, 31])(
    'types no wake into a question box left open %i minutes',
    async (minutesOpen) => {
      vi.useFakeTimers()
      const askedAt = Date.now() - minutesOpen * 60_000
      const askRow: AgentStatusIpcPayload = {
        paneKey: PANE_KEY,
        terminalHandle: TERMINAL_HANDLE,
        connectionId: null,
        agentType: 'claude',
        state: 'waiting',
        prompt: '',
        toolName: 'AskUserQuestion',
        receivedAt: askedAt,
        stateStartedAt: askedAt
      }
      const db = createDatabase('orca-claude-question-hold-')
      const { runtime, write } = await createRuntime(db, {
        launchAgent: 'claude',
        foregroundProcess: 'claude',
        size: { cols: 120, rows: 40 },
        getAgentStatusSnapshotForPane: (paneKey) => (paneKey === PANE_KEY ? [askRow] : [])
      })
      try {
        await runtime.listTerminals()
        runtime.onPtyData(PTY_ID, paint(QUESTION_BOX), 1)
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(4_000)

        const run = createBoundRun(db, 'Question box hold')
        const message = insertDirectRunMessage(db, run.id, 'Worker finished')
        runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
        await vi.advanceTimersByTimeAsync(10_000)

        expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'prompt' })
        expect(write).not.toHaveBeenCalled()
        expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

        // A dismissed box (Esc posts no hook) leaves the row waiting; the screen releases the hold.
        runtime.onPtyData(PTY_ID, paint(COMPOSER), 2)
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(write.mock.calls.map(([, data]) => isMailboxPointer(data) || data)).toEqual([
          true,
          '\r'
        ])
        expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      } finally {
        db.close()
      }
    }
  )

  it('types no wake into a question box opened with no hook', async () => {
    const pane = await createUnhookedClaudePane()
    try {
      await pane.paintAndWait(paint(QUESTION_BOX))
      await vi.advanceTimersByTimeAsync(4_000)
      const message = pane.deliverMail()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(pane.runtime.readTerminalMailHold(message.holdKey)).toEqual({ kind: 'prompt' })
      expect(pointerCount(pane.write)).toBe(0)
      expect(pane.isDelivered(message.id)).toBe(false)

      await pane.paintAndWait(pane.composer())
      await vi.advanceTimersByTimeAsync(12_000)
      expect(pointerCount(pane.write)).toBe(1)
      expect(pane.enters()).toBe(1)
      expect(pane.isDelivered(message.id)).toBe(true)
    } finally {
      pane.db.close()
    }
  })

  it('holds Enter when a question box opens on a reattached pane after the wake is staged with no hook', async () => {
    const pane = await createUnhookedClaudePane()
    const stagedFrame = () => ({ lines: [RULE, `❯ ${pane.staged()}`, RULE], draft: pane.staged() })
    let frame: RuntimeTerminalProjection = { lines: COMPOSER }
    const write = (ptyId: string, data: string): boolean => {
      // The harness types its write spy as a bare vi.fn(), so call it through Reflect to stay typed.
      Reflect.apply(pane.write, undefined, [ptyId, data])
      frame = data === '\r' ? { lines: COMPOSER } : stagedFrame()
      return true
    }
    pane.runtime.setPtyController({
      write,
      writeWithSettlement: settledWriteStub(write),
      kill: vi.fn(),
      getForegroundProcess: async () => 'claude',
      getSize: () => ({ cols: 120, rows: 40 }),
      serializeProviderBuffer: async () => ({
        data: '',
        cols: 120,
        rows: 40,
        seq: pane.outputSequence(),
        source: 'headless',
        alternateScreen: false,
        visibleProjection: frame
      })
    })
    try {
      await pane.paintAndWait(pane.composer())
      await vi.advanceTimersByTimeAsync(4_000)
      pane.runtime['providerSnapshotPreferredPtys'].add(PTY_ID)
      const message = pane.deliverMail()
      await vi.advanceTimersByTimeAsync(100)
      expect(pointerCount(pane.write)).toBe(1)
      expect(pane.enters()).toBe(0)

      // Output outdates the provider's cached frame; Enter must capture a current one first.
      frame = { lines: QUESTION_BOX }
      pane.paint(paint(QUESTION_BOX))
      await vi.advanceTimersByTimeAsync(10_000)
      expect(pane.runtime.readTerminalMailHold(message.holdKey)).toEqual({ kind: 'prompt' })
      expect(pane.enters()).toBe(0)
      expect(pane.isDelivered(message.id)).toBe(false)

      frame = stagedFrame()
      pane.paint(pane.composer(pane.staged()))
      await vi.advanceTimersByTimeAsync(12_000)
      expect(pointerCount(pane.write)).toBe(1)
      expect(pane.enters()).toBe(1)
      expect(pane.isDelivered(message.id)).toBe(true)
    } finally {
      pane.db.close()
    }
  })
})

/** A headless Claude pane with no hook rows whose composer echoes the staged wake and clears on Enter. */
async function createUnhookedClaudePane() {
  vi.useFakeTimers()
  const db = createDatabase('orca-claude-question-unhooked-')
  const { runtime, write } = await createRuntime(db, {
    headless: true,
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    size: { cols: 120, rows: 40 }
  })
  await runtime.listTerminals()
  let sequence = 0
  let outputSequence = 0
  let staged = ''
  const paintPane = (screen: string): void => {
    outputSequence = runtime.onPtyData(PTY_ID, screen, ++sequence)
  }
  const composer = (text = ''): string =>
    `${paint([RULE, `❯ ${text}`, RULE])}\x1b[21;${text.length + 3}H`
  write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      staged = data.trim()
      paintPane(composer(staged))
    } else if (data === '\r') {
      paintPane(composer())
    }
    return true
  })
  return {
    db,
    runtime,
    write,
    composer,
    paint: paintPane,
    staged: () => staged,
    outputSequence: () => outputSequence,
    enters: () => write.mock.calls.filter(([, data]) => data === '\r').length,
    isDelivered: (id: string) => Boolean(db.getMessageById(id)?.delivered_at),
    paintAndWait: async (screen: string): Promise<void> => {
      paintPane(screen)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
    },
    deliverMail: () => {
      const run = createBoundRun(db, 'Deliver after the Claude dialog')
      const message = insertDirectRunMessage(db, run.id, 'The sample is ready')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      return { id: message.id, holdKey: `run:${run.id}` }
    }
  }
}
