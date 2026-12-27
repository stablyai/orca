import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  insertDirectRunMessage,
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

function codexRow(open: boolean, receivedAt: number): AgentStatusIpcPayload {
  return {
    paneKey: PANE_KEY,
    connectionId: null,
    agentType: 'codex',
    state: open ? 'waiting' : 'working',
    prompt: 'Build the page',
    ...(open
      ? {
          toolName: 'request_user_input_async',
          interactivePrompt: '{"questions":[{"question":"Which color?"}]}'
        }
      : {}),
    receivedAt,
    stateStartedAt: receivedAt
  }
}

async function codexAskingWithMail() {
  vi.useFakeTimers()
  const db = createDatabase('orca-codex-question-mail-hold-')
  let row: AgentStatusIpcPayload | null = null
  const { runtime, write } = await createRuntime(db, {
    foregroundProcess: 'codex',
    getAgentStatusSnapshotForPane: (paneKey) => (row && paneKey === PANE_KEY ? [row] : [])
  })
  await driveToLiveIdle(runtime)
  await vi.advanceTimersByTimeAsync(4_000)
  runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]0;⠋ Codex\x07', 2)
  row = codexRow(true, Date.now())
  const run = createBoundRun(db, 'Codex question')
  return {
    db,
    runtime,
    write,
    setRow: (next: AgentStatusIpcPayload) => (row = next),
    sendMail: () => {
      insertDirectRunMessage(db, run.id, 'Worker finished')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    }
  }
}

it("types no mail over Codex's open async question, and delivers mid-turn once it is answered", async () => {
  const codex = await codexAskingWithMail()
  try {
    codex.sendMail()
    // Longer than a hook row stays fresh: one command can run that long without another hook.
    for (let minute = 0; minute < 31; minute++) {
      codex.runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]0;⠋ Codex\x07', 3)
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(codex.write).not.toHaveBeenCalled()

    codex.setRow(codexRow(false, Date.now()))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(codex.write)).toBe(1)
  } finally {
    codex.db.close()
  }
})

it.each([
  { left: 'an earlier process', respawned: true, title: '⠋ Codex' },
  { left: 'a turn that ended', respawned: false, title: 'Codex done' }
])('delivers past a question left by $left', async ({ respawned, title }) => {
  const codex = await codexAskingWithMail()
  try {
    await vi.advanceTimersByTimeAsync(1_000)
    if (respawned) {
      codex.runtime.parts.input.agentPromptLifecycles.startGeneration(PTY_ID)
    }
    codex.runtime.parts.ingestion.onPtyData(PTY_ID, `\x1b]0;${title}\x07`, 3)
    codex.sendMail()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(codex.write)).toBe(1)
  } finally {
    codex.db.close()
  }
})

// Rows as Codex 0.158 and 0.160 paint them.
const CODEX_HEADER = '  >_ OpenAI Codex (v0.160.0)\r\n     ~/scratch\r\n\r\n'
const CODEX_FOOTER = '\r\n\r\n  GPT-6.1-Sol medium · ~/scratch\r\n  ? for shortcuts\x1b[5;'
const CODEX_EMPTY_COMPOSER = `${CODEX_HEADER}\r\n› \x1b[2mAsk Codex to do anything\x1b[22m${CODEX_FOOTER}3H`
const CODEX_DRAFT = `${CODEX_HEADER}\r\n› do not deploy unless${CODEX_FOOTER}23H`
const CODEX_ULTRA_DRAFT = CODEX_DRAFT.replace('›', '»')
const CODEX_ULTRA_EMPTY_COMPOSER = CODEX_EMPTY_COMPOSER.replace('›', '»')
const CODEX_OLD_EMPTY_COMPOSER = CODEX_EMPTY_COMPOSER.replace(
  'Ask Codex to do anything',
  'Explain this codebase'
)
// 0.180 paints these borders when the terminal reports no background color.
const CODEX_BORDER = '─'.repeat(120)
const CODEX_BORDERED_EMPTY_COMPOSER = `${CODEX_HEADER}${CODEX_BORDER}\r\n› Ask Codex to do anything\r\n${CODEX_BORDER}\r\n  GPT-6.1-Sol medium · ~/scratch\x1b[5;3H`
const CODEX_BORDERED_BUSY_COMPOSER = CODEX_BORDERED_EMPTY_COMPOSER.replace(
  CODEX_HEADER,
  `${CODEX_HEADER}• Working (3s • esc to interrupt)\r\n\r\n`
).replace('[5;', '[7;')
const CODEX_DRAFT_UNDER_SENT_PLACEHOLDER = `${CODEX_HEADER}› Explain this codebase\r\n\r\n› do not deploy unless${CODEX_FOOTER.replace('5;', '6;')}23H`
const CODEX_PLAN_MENU = `${CODEX_HEADER}  Implement this plan?

› 1. Yes, implement this plan          Switch to Default and start coding.
  2. Yes, clear context and implement  Fresh thread. Context: 7% used.
  3. No, stay in Plan mode             Continue planning with the model.

  enter select · esc back`.replaceAll(/\r?\n/g, '\r\n')
const CODEX_APPROVAL = `${CODEX_HEADER}  Would you like to run the following command?

  $ touch approved.txt

› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with \`touch approved.txt\` (p)
  3. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel`.replaceAll(/\r?\n/g, '\r\n')
const CODEX_TRANSCRIPT_VIEW = `/ T R A N S C R I P T / / /

› Explain this codebase

• It is an app.

Browsing · ↑↓/jk scroll · ⌃t details · ↵ rewind · esc back`.replaceAll(/\r?\n/g, '\r\n')
const CODEX_TEXT_ENTRY_VIEW = `${CODEX_HEADER}› Explain this codebase

• It is an app.

  Custom review instructions
▌ only the tests

  Press enter to confirm or esc to go back`.replaceAll(/\r?\n/g, '\r\n')

async function codexReattached(
  savedState: 'done' | null,
  screen: string | null,
  repainted?: string
) {
  vi.useFakeTimers()
  const db = createDatabase('orca-codex-restored-done-mail-')
  const size = { cols: 120, rows: 40 }
  const savedRow = savedState && { ...codexRow(false, Date.now() - 60_000), state: savedState }
  const { runtime, write, requestRepaint } = await createRuntime(db, {
    foregroundProcess: 'codex',
    size,
    getAgentStatusSnapshotForPane: (paneKey) => (savedRow && paneKey === PANE_KEY ? [savedRow] : [])
  })
  vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue(
    savedState && { state: savedState }
  )
  if (repainted) {
    requestRepaint.mockImplementation(async () => {
      runtime.parts.ingestion.onPtyData(PTY_ID, `\x1b[H\x1b[2J${repainted}`, 1)
      return true
    })
  }
  await runtime.listTerminals()
  const run = createBoundRun(db, 'Codex restored as done')
  const message = insertDirectRunMessage(db, run.id, 'Worker finished')
  if (screen) {
    runtime.parts.screens.seedHeadlessTerminal(PTY_ID, screen, size)
    runtime.parts.screens.seedTerminalRestoreTail(PTY_ID, { text: screen })
  }
  runtime.startReattachedOutputClock(PTY_ID)
  runtime.restoreReattachedAgentStatus(PTY_ID)
  return { db, runtime, write, message }
}

it.each([
  { shown: 'plan menu', screen: CODEX_PLAN_MENU },
  { shown: 'command approval', screen: CODEX_APPROVAL },
  { shown: 'unsent draft', screen: CODEX_DRAFT },
  { shown: 'unsent draft at Ultra effort', screen: CODEX_ULTRA_DRAFT },
  { shown: 'draft under a sent stock prompt', screen: CODEX_DRAFT_UNDER_SENT_PLACEHOLDER },
  { shown: 'transcript view', screen: CODEX_TRANSCRIPT_VIEW },
  { shown: 'text entry under a sent stock prompt', screen: CODEX_TEXT_ENTRY_VIEW },
  { shown: 'bordered composer of a running turn', screen: CODEX_BORDERED_BUSY_COMPOSER }
])(
  'types no mail into the $shown of a Codex restored as done, and delivers at its empty composer',
  async ({ screen }) => {
    const { db, runtime, write, message } = await codexReattached('done', screen)
    try {
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      expect(write).not.toHaveBeenCalled()
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()

      runtime.parts.ingestion.onPtyData(PTY_ID, `\x1b[H\x1b[2J${CODEX_EMPTY_COMPOSER}`, 1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(pointerCount(write)).toBe(1)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  }
)

it.each([
  { shown: 'its empty composer at Ultra effort', screen: CODEX_ULTRA_EMPTY_COMPOSER },
  { shown: 'an empty composer with an older placeholder', screen: CODEX_OLD_EMPTY_COMPOSER },
  { shown: 'an empty composer between borders', screen: CODEX_BORDERED_EMPTY_COMPOSER },
  { shown: 'no screen until it repaints', screen: null, repainted: CODEX_EMPTY_COMPOSER }
])('delivers to a Codex restored as done that shows $shown', async ({ screen, repainted }) => {
  const { db, write, message } = await codexReattached('done', screen, repainted)
  try {
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('types no mail into the transcript view of a Codex reattached without a saved status', async () => {
  const { db, runtime, write, message } = await codexReattached(
    null,
    CODEX_TRANSCRIPT_VIEW,
    CODEX_TRANSCRIPT_VIEW
  )
  try {
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(write).not.toHaveBeenCalled()
    expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()
  } finally {
    db.close()
  }
})
