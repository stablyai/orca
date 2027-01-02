import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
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
    size: { cols: 120, rows: 40 },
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
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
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

// Rows as Codex 0.160 to 0.180 paint them.
const CODEX_HEADER = '  >_ OpenAI Codex (v0.160.0)\n     ~/scratch\n\n'
const CODEX_EMPTY_COMPOSER = `${CODEX_HEADER}› Ask Codex to do anything\n\n  GPT-6.1-Sol medium · ~/scratch\n  ? for shortcuts`
const CODEX_SHORTCUT_HELP = CODEX_EMPTY_COMPOSER.replace('? for shortcuts', '? / esc close')
const CODEX_PLAN_MENU = `${CODEX_HEADER}  Implement this plan?

› 1. Yes, implement this plan          Switch to Default and start coding.
  2. No, stay in Plan mode             Continue planning with the model.

  enter select · esc back`
const CODEX_APPROVAL = `  Would you like to run the following command?

  $ touch approved.txt

› 1. Yes, proceed (y)
  2. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel`
const CODEX_QUESTION = `  Which color?

› 1. Red
  2. Blue

  tab to add notes | enter to submit answer | esc to interrupt`
const CODEX_TEXT_ENTRY = `  Custom review instructions
▌ only the tests

  Press enter to confirm or esc to go back`
const CODEX_TRANSCRIPT = `/ T R A N S C R I P T / / /

› Explain this codebase

Browsing · ↑↓/jk scroll · ⌃t details · ↵ rewind · esc back`

// Codex 0.180 hides its cursor while these, or the text selected in the transcript, have the keys.
const CURSOR_HIDDEN = '\x1b[?25l'
const CODEX_SESSION_LIST = ` Resume a previous session

 Filter:  Cwd  All    Status:  Active  Archived    Sort:  Updated  Created
 Type to search
   \u203a 2s ago      Another talk

 enter resume   ^a archive   esc exit   ^c exit   tab focus sort/filter   ←/→ change option
 ^o comfortable view   ^t transcript   ^e expand   ↑/↓ browse${CURSOR_HIDDEN}`
const CODEX_WARNINGS = `${CODEX_HEADER}› Explain this codebase

  Warnings · 1 of 1 · Startup
  MCP startup incomplete (failed: docs)

  k keep & next · esc dismiss & close · ^o copy${CURSOR_HIDDEN}`
const CODEX_SELECTED_TEXT = `${CODEX_EMPTY_COMPOSER.replace(
  '? for shortcuts',
  '^c copy · enter copy & follow · esc clear'
)}${CURSOR_HIDDEN}`
const CODEX_SELECTED_TEXT_OVER_DRAFT = CODEX_SELECTED_TEXT.replace(
  'Ask Codex to do anything',
  'do not deploy unless'
)

// Codex 0.180 splits a wide screen with a rule from top to bottom.
const codexRule = (column: number) =>
  Array.from({ length: 40 }, (_, row) => `\x1b[${row + 1};${column}H│`).join('')
const codexBesideCommandCenter = (draft: string) =>
  `\x1b[?1049h\x1b[H\x1b[2J${codexRule(37)}\x1b[1;3HCommand Center  by Project\x1b[6;3H› ○ 修复构建` +
  `\x1b[38;41HGPT-6.1-Sol medium · ~/scratch\x1b[36;39H\x1b[1m›\x1b[22m ${draft}`
const CODEX_COMMAND_CENTER = `${codexBesideCommandCenter('')}\x1b[36;39H›\x1b[40;3H? help · esc back\x1b[?25l`
const CODEX_SIDE_CHAT =
  `\x1b[?1049h${codexRule(80)}\x1b[36;1H›\x1b[38;3HGPT-6.1-Sol medium · ~/scratch` +
  '\x1b[1;82HSide chat  ×                     +  ›\x1b[38;83HGPT-6.1-Sol medium · Agent' +
  '\x1b[36;81H\x1b[1m›\x1b[22m \x1b[2mAsk a follow-up question\x1b[22m\x1b[36;83H'

async function codexRestoredAsDone(shown: string) {
  vi.useFakeTimers()
  const screen = shown.replaceAll('\n', '\r\n')
  const db = createDatabase('orca-codex-restored-done-mail-')
  const size = { cols: 120, rows: 40 }
  const savedRow = { ...codexRow(false, Date.now() - 60_000), state: 'done' as const }
  const { runtime, write } = await createRuntime(db, {
    foregroundProcess: 'codex',
    size,
    getAgentStatusSnapshotForPane: (paneKey) => (paneKey === PANE_KEY ? [savedRow] : [])
  })
  vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue({ state: 'done' })
  await runtime.parts.queries.listTerminals()
  insertDirectRunMessage(db, createBoundRun(db, 'Codex restored as done').id, 'Worker finished')
  runtime.parts.screens.seedHeadlessTerminal(PTY_ID, screen, size)
  runtime.parts.screens.seedTerminalRestoreTail(PTY_ID, { text: screen })
  runtime.parts.records.startReattachedOutputClock(PTY_ID)
  runtime.parts.agents.restoreReattachedAgentStatus(PTY_ID)
  return { db, runtime, write }
}

it.each([
  { shown: 'plan menu', screen: CODEX_PLAN_MENU },
  { shown: 'command approval', screen: CODEX_APPROVAL },
  { shown: 'question', screen: CODEX_QUESTION },
  { shown: 'text entry', screen: CODEX_TEXT_ENTRY },
  { shown: 'transcript', screen: CODEX_TRANSCRIPT },
  { shown: 'session list', screen: CODEX_SESSION_LIST },
  { shown: 'warnings', screen: CODEX_WARNINGS },
  { shown: 'draft left unsent under selected text', screen: CODEX_SELECTED_TEXT_OVER_DRAFT },
  { shown: 'Command Center', screen: CODEX_COMMAND_CENTER },
  { shown: 'side chat', screen: CODEX_SIDE_CHAT }
])(
  'types no mail into the $shown of a Codex restored as done, and delivers once it closes',
  async ({ screen }) => {
    const { db, runtime, write } = await codexRestoredAsDone(screen)
    try {
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      expect(write).not.toHaveBeenCalled()

      const composer = CODEX_EMPTY_COMPOSER.replaceAll('\n', '\r\n')
      runtime.parts.ingestion.onPtyData(PTY_ID, `\x1b[H\x1b[2J${composer}`, 1)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(pointerCount(write)).toBe(1)
    } finally {
      db.close()
    }
  }
)

it('types no mail into a menu opened while Codex works, and delivers mid-turn once it closes', async () => {
  const codex = await codexAskingWithMail()
  const paint = async (screen: string) => {
    const painted = `\x1b]0;⠋ Codex\x07\x1b[H\x1b[2J${screen.replaceAll('\n', '\r\n')}`
    codex.runtime.parts.ingestion.onPtyData(PTY_ID, painted, 3)
    await codex.runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  try {
    codex.setRow(codexRow(false, Date.now()))
    await paint(CODEX_PLAN_MENU)
    codex.sendMail()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(codex.write).not.toHaveBeenCalled()

    await paint(CODEX_EMPTY_COMPOSER)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(codex.write)).toBe(1)
  } finally {
    codex.db.close()
  }
})

it('holds mail in a wrapped Codex side chat until the main composer takes input again', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-wrapped-codex-mail-')
  try {
    const row = { ...codexRow(false, Date.now()), state: 'done' as const }
    const { runtime, write } = await createRuntime(db, {
      launchAgent: null,
      foregroundProcess: 'python3',
      size: { cols: 120, rows: 40 },
      getAgentStatusSnapshotForPane: (key) => (key === PANE_KEY ? [row] : [])
    })
    await driveToLiveIdle(runtime)
    runtime.parts.ingestion.onPtyData(PTY_ID, CODEX_SIDE_CHAT, 2)
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
    const message = insertDirectRunMessage(db, createBoundRun(db, 'Wrapped Codex').id, 'Ready')
    runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(write).not.toHaveBeenCalled()
    expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()

    runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b[36;3H', 3)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
  } finally {
    db.close()
  }
})

it('never types mail into a draft left unsent beside the Command Center', async () => {
  const { db, runtime, write } = await codexRestoredAsDone(
    codexBesideCommandCenter('do not deploy unless ')
  )
  try {
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(write).not.toHaveBeenCalled()

    runtime.parts.ingestion.onPtyData(PTY_ID, codexBesideCommandCenter(''), 1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
  } finally {
    db.close()
  }
})

it.each([
  { shown: 'shortcut help under its composer', screen: CODEX_SHORTCUT_HELP },
  {
    shown: 'transcript browsing above its composer',
    screen: CODEX_EMPTY_COMPOSER.replace(
      '? for shortcuts',
      'Browsing · ↑↓/jk scroll · ←→/hl prompts · ⌃t details · ↵ rewind · esc back'
    )
  },
  {
    shown: 'a focused activity row above its composer',
    screen: CODEX_EMPTY_COMPOSER.replace(
      '? for shortcuts',
      '↑ previous · ↓ next · enter expand · esc back'
    )
  },
  { shown: 'selected text above its empty composer', screen: CODEX_SELECTED_TEXT },
  {
    shown: 'a side pane with keys of its own',
    screen: `${CODEX_EMPTY_COMPOSER.replace('? for shortcuts', '')}${' '.repeat(80)}│ enter open · esc back`
  }
])('delivers to a Codex restored as done that shows $shown', async ({ screen }) => {
  const { db, write } = await codexRestoredAsDone(screen)
  try {
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
  } finally {
    db.close()
  }
})
