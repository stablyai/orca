import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createRuntime,
  LAUNCH_TOKEN,
  PANE_KEY,
  PTY_ID,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  recordTerminalLaunchMetadata,
  resolveTerminalLaunchResult
} from '../launch/terminal-launch-result'
import { TUI_IDLE_POLL_INTERVAL_MS, TUI_IDLE_QUIESCENCE_MS } from './terminal-idle-policy'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

// zcode-app-cli 3.18.2-47 at launch, captured at 200x50: header card, composer, status row.
const LAUNCH_SCREEN = readFileSync(
  join(__dirname, '../../__fixtures__/zcode-app-cli-composer-ready.txt'),
  'utf8'
)
const STATUS_ROW = ' ◈ account:zai/GLM-5.3-Flash ─ ◉ yolo ─ ⚡ max ─ ctx 99% left'
const WAIT_MS = 20_000

function zcodeFrame(
  transcript: string,
  composer = '',
  topBorder = '─'.repeat(200),
  statusRow = STATUS_ROW
): string {
  const rule = '─'.repeat(200)
  return `\x1b[?2026h\x1b[2J\x1b[H${transcript}\r\n${topBorder}\r\n${composer}\r\n${rule}\r\n${statusRow}\x1b[?2026l`
}

function turnFrame(turnStatus: string): string {
  return zcodeFrame(`> Reply with exactly: PING\r\n${turnStatus}`)
}

describe('tui-idle on a launched ZCode (#70200)', () => {
  let db: OrchestrationDb
  const hookRows: AgentStatusIpcPayload[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    db = new OrchestrationDb(':memory:')
    hookRows.length = 0
  })
  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  async function launchZCode() {
    const { runtime } = await createRuntime(db, {
      launchAgent: 'zcode',
      foregroundProcess: 'node',
      size: { cols: 200, rows: 50 },
      getAgentStatusSnapshotForPane: (paneKey) => hookRows.filter((r) => r.paneKey === paneKey)
    })
    await runtime.parts.queries.listTerminals()
    const pty = runtime.parts.records.ptysById.get(PTY_ID)
    if (!pty) {
      throw new Error('the harness pane has no runtime record')
    }
    const spawned = { id: PTY_ID }
    recordTerminalLaunchMetadata(
      pty,
      spawned,
      resolveTerminalLaunchResult(spawned, {}),
      'zcode --mode yolo'
    )
    runtime.parts.ingestion.onPtyData(PTY_ID, `\x1b]133;C\x07${LAUNCH_SCREEN}`, Date.now())
    return runtime
  }

  async function waitOutcome(
    runtime: Awaited<ReturnType<typeof launchZCode>>,
    timeoutMs: number,
    eachSecond?: (second: number) => void
  ): Promise<unknown> {
    const waiting = runtime.parts.input
      .waitForTerminal(TERMINAL_HANDLE, { condition: 'tui-idle', timeoutMs })
      .then((result) => result.satisfied)
      .catch((error: Error) => error.message)
    await vi.dynamicImportSettled()
    for (let second = 0; second * 1000 <= timeoutMs + TUI_IDLE_POLL_INTERVAL_MS; second++) {
      eachSecond?.(second)
      await vi.advanceTimersByTimeAsync(1000)
    }
    return waiting
  }

  it('settles once the launch composer has painted and gone quiet, with no hook or title yet', async () => {
    const runtime = await launchZCode()
    await vi.advanceTimersByTimeAsync(TUI_IDLE_QUIESCENCE_MS)
    await expect(waitOutcome(runtime, WAIT_MS)).resolves.toBe(true)
  })

  function endTurn(runtime: Awaited<ReturnType<typeof launchZCode>>): void {
    runtime.parts.ingestion.onPtyData(
      PTY_ID,
      `\x1b]0;ZC | ⠋ thinking…\x07${turnFrame('[ 🕑 1s ]')}`,
      Date.now()
    )
    hookRows.push({
      paneKey: PANE_KEY,
      connectionId: null,
      receivedAt: Date.now(),
      stateStartedAt: Date.now(),
      state: 'done',
      prompt: 'Reply with exactly: PING',
      agentType: 'zcode',
      launchToken: LAUNCH_TOKEN
    })
    runtime.parts.ingestion.ingestSyntheticTitleFrame(PTY_ID, '\x1b]0;ZCode ready\x07')
    runtime.parts.ingestion.onPtyData(
      PTY_ID,
      `\x1b]0;ZC | Reply with exactly: PING\x07${turnFrame('[ ✓ 9s ]')}`,
      Date.now()
    )
  }

  it('settles after a turn once quiet, even when ZCode retitles the pane after Orca writes `ZCode ready`', async () => {
    const runtime = await launchZCode()
    endTurn(runtime)
    await expect(waitOutcome(runtime, WAIT_MS)).resolves.toBe(true)
  })

  // Guards requiresQuiet: a hookless turn leaves the last Stop fresh, so only the ticking timer holds it off.
  it('never settles while a turn with no prompt hook repaints its timer after a Stop', async () => {
    const runtime = await launchZCode()
    endTurn(runtime)
    const outcome = waitOutcome(runtime, WAIT_MS, (second) =>
      runtime.parts.ingestion.onPtyData(
        PTY_ID,
        `\x1b]0;ZC | ⠋ thinking…\x07${turnFrame(`[ 🕛 ${second}s ]`)}`,
        Date.now()
      )
    )
    await expect(outcome).resolves.toBe('timeout')
  })

  it('never settles over a draft typed into the composer', async () => {
    const runtime = await launchZCode()
    runtime.parts.ingestion.onPtyData(
      PTY_ID,
      zcodeFrame('> earlier turn', 'half-typed prompt'),
      Date.now()
    )
    await expect(waitOutcome(runtime, WAIT_MS)).resolves.toBe('timeout')
  })

  it('settles on the empty Plan-mode composer once quiet', async () => {
    const runtime = await launchZCode()
    runtime.parts.ingestion.onPtyData(
      PTY_ID,
      zcodeFrame(
        '> earlier turn',
        '  Research and plan before making changes',
        `${'─'.repeat(192)} Plan ──`
      ),
      Date.now()
    )
    await expect(waitOutcome(runtime, WAIT_MS)).resolves.toBe(true)
  })

  // At 80 columns the search header loses its `Esc close`; the status row keeps its counter.
  it.each([
    [
      'search',
      '── Search 1/1: reply with exactly: PING and nothing else · n/N next/prev · Es...',
      'find 1/1'
    ],
    [
      'cursor',
      '── Transcript 2/2 retained · Alt+Up/Down navigate · Ctrl+O expand · Esc close ──',
      'msg 2/2'
    ]
  ])(
    'never settles while the transcript %s view is open above the composer',
    async (_view, header, counter) => {
      const runtime = await launchZCode()
      runtime.parts.ingestion.onPtyData(
        PTY_ID,
        zcodeFrame(
          `${header}\r\n\r\n› PING`,
          '',
          '─'.repeat(80),
          ` ◈ GLM-5.3-Flash ─ ◉ yolo ─ ⚡ max ─ ctx 99% ─ ${counter}`
        ),
        Date.now()
      )
      await expect(waitOutcome(runtime, WAIT_MS)).resolves.toBe('timeout')
    }
  )
})
