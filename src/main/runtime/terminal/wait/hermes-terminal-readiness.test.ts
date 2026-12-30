import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalRows } from '../../../daemon/emulation/terminal-screen-projection'
import { mayShowHermesGhostSuggestion } from '#shared/terminal/input/hermes-composer'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { liveTextClearingBlockedTail } from './blocked-tail-screen-clear'
import { restoreFromReattachedReadyScreen } from './reattached-ready-screen'
import type { RuledScreen } from './screen-input-veto'
import { evaluateTuiIdle } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const FIXTURES_DIR = join(__dirname, '../../__fixtures__')
const FIXED_NOW = 1_700_000_000_000

// Hermes 0.22+ 256-color palette from real captures (hermes-0-22-*.txt):
// border=173, ready=72, muted=178, text=230, hint-cursor ink=231.
const READY_ROW =
  ' \x1b[38;5;173m─ \x1b[38;5;72mready\x1b[38;5;178m │ fake model │ 10/128k │ 25s │ ✓ 11s │ voice off\x1b[39m'
const READY_ROW_BATTERY =
  ' \x1b[38;5;173m─ \x1b[38;5;72m⚡ 92% │ ready\x1b[38;5;178m | fake model | 12s\x1b[39m'
const BUSY_ROW =
  ' \x1b[38;5;173m─ \x1b[38;5;178m(⊙_⊙) cogitating… · 3s │ fake model │ 14s │ voice off\x1b[39m'
const STARTING_ROW = ' \x1b[38;5;173m─ \x1b[38;5;178msummoning hermes… │  │ voice off\x1b[39m'

const promptPrefix = (prefix = '❯'): string => ` \x1b[38;5;230m\x1b[1m${prefix}\x1b[22m\x1b[39m `

/** Hermes `textInput.tsx` ghost suggestion: hintCursorCell(ch, muted) + colorizeHint(rest, muted). */
function hermesHintChipSuggestion(text: string, prefix = '❯'): string {
  const full = `${text}  ⇥ Tab`
  const [first = '', ...rest] = [...full]
  return `${promptPrefix(prefix)}\x1b[48;5;178m\x1b[38;5;231m${first}\x1b[49m\x1b[38;5;178m${rest.join('')}\x1b[39m`
}

/** Truecolor variant of Hermes `hintCursorCell` + `colorizeHint`. */
function hermesRgbHintChipSuggestion(text: string, prefix = '❯'): string {
  const full = `${text}  ⇥ Tab`
  const [first = '', ...rest] = [...full]
  return `${promptPrefix(prefix)}\x1b[48;2;160;140;110m\x1b[38;2;0;0;0m${first}\x1b[49m\x1b[38;2;160;140;110m${rest.join('')}\x1b[39m`
}

/** User-typed text in Hermes (`color = theme.color.text`, default bg). */
function hermesTypedDraft(text: string, prefix = '❯'): string {
  return `${promptPrefix(prefix)}\x1b[38;5;230m${text}\x1b[39m`
}

let emulator: HeadlessEmulator | null = null

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(FIXED_NOW)
})

afterEach(() => {
  emulator?.dispose()
  emulator = null
  vi.useRealTimers()
})

async function paintRuledScreen(
  data: string,
  size: { cols: number; rows: number } = { cols: 120, rows: 31 }
): Promise<RuledScreen> {
  emulator?.dispose()
  emulator = new HeadlessEmulator(size)
  await emulator.write(data)
  const projected = projectTerminalRows(emulator.getVisibleRows())
  const hermesGhostSuggestionReady =
    mayShowHermesGhostSuggestion(projected.lines) && emulator.hasVerifiedHermesGhostSuggestion()
  return {
    ...projected,
    alternateScreen: emulator.isAlternateScreen,
    ...(hermesGhostSuggestionReady ? { hermesGhostSuggestionReady: true } : {})
  }
}

function makePty(overrides: Partial<RuntimePtyWorktreeRecord> = {}): RuntimePtyWorktreeRecord {
  return {
    ptyId: 'pty-hermes',
    incarnationId: 'inc-hermes',
    worktreeId: 'repo::/wt',
    connectionId: null,
    runtimeSessionOwned: false,
    isWsl: null,
    wslDistro: null,
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: 'hermes',
    launchCommandAgent: null,
    agentSessionOwners: [],
    foregroundAgent: null,
    connected: true,
    disconnectedAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: 'idle',
    lastAgentStatusObservedLive: true,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: '✓ session · fake-model',
    lastOscTitleAt: 1,
    lastOscTitleEpochMs: FIXED_NOW,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: null,
    titleUpdatedAt: null,
    lastOutputAt: FIXED_NOW,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailPreview: null,
    waitBlockedAt: null,
    ...overrides
  }
}

function evaluateHermesScreen(
  screen: RuledScreen,
  options: {
    pty?: Partial<RuntimePtyWorktreeRecord>
    caughtUpScreen?: RuledScreen | null
    firstPartyStatus?: TuiIdleEvidenceSource['getFirstPartyAgentStatus'] extends (
      ...args: never[]
    ) => infer R
      ? R
      : never
  } = {}
) {
  const source: TuiIdleEvidenceSource = {
    quiescenceMs: 3_000,
    getAdoptedPtyIdleStatus: () => null,
    getPaneAgent: () => 'hermes',
    getFirstPartyAgentStatus: () => options.firstPartyStatus ?? null,
    readScreenLines: () => screen.lines,
    readRuledScreen: () => screen,
    readCaughtUpRuledScreen: () =>
      options.caughtUpScreen === undefined ? screen : options.caughtUpScreen
  }
  return evaluateTuiIdle(
    ptyTuiIdleEvidence(source, makePty(options.pty), () => screen.lines.join('\n'))
  )
}

function topStatusbarFrame(composerRow: string, statusRow = READY_ROW, extra = ''): string {
  return `\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H\x1b[28;1H Previous reply.\x1b[30;1H${statusRow}\x1b[31;1H${composerRow}${extra}\x1b[31;1H`
}

function bottomStatusbarFrame(composerRow: string, statusRow = READY_ROW, extra = ''): string {
  return `\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H\x1b[28;1H Previous reply.\x1b[30;1H${composerRow}\x1b[31;1H${statusRow}${extra}\x1b[31;1H`
}

describe('Hermes inline prompt suggestion readiness (#95006)', () => {
  it.each([
    [
      'top statusbar (256-color hint chip)',
      topStatusbarFrame(hermesHintChipSuggestion('Run the unit tests'))
    ],
    [
      'bottom statusbar (256-color hint chip)',
      bottomStatusbarFrame(hermesHintChipSuggestion('Run the unit tests'))
    ],
    [
      'top statusbar (truecolor RGB hint chip)',
      topStatusbarFrame(hermesRgbHintChipSuggestion('Check CI logs'))
    ],
    [
      'bottom statusbar (truecolor RGB hint chip)',
      bottomStatusbarFrame(hermesRgbHintChipSuggestion('Check CI logs'))
    ],
    [
      'named profile prefix',
      topStatusbarFrame(hermesHintChipSuggestion('Summarize changes', 'coder ❯'))
    ],
    [
      'battery + ASCII pipe status row',
      bottomStatusbarFrame(hermesHintChipSuggestion('Ship the fix'), READY_ROW_BATTERY)
    ],
    ['skin symbol ⚔', topStatusbarFrame(hermesHintChipSuggestion('Inspect diff', '⚔'))],
    ['skin symbol Ψ', topStatusbarFrame(hermesHintChipSuggestion('Inspect diff', 'Ψ'))],
    ['skin symbol ◉', topStatusbarFrame(hermesHintChipSuggestion('Inspect diff', '◉'))],
    ['skin symbol ✦', topStatusbarFrame(hermesHintChipSuggestion('Inspect diff', '✦'))],
    ['wide CJK first glyph', topStatusbarFrame(hermesHintChipSuggestion('检查单元测试'))],
    [
      'Ink cursor-forward skipped internal spaces',
      topStatusbarFrame(
        `${promptPrefix()}\x1b[48;5;178m\x1b[38;5;231mR\x1b[49m\x1b[38;5;178mun\x1b[1Cthe\x1b[1Ctests\x1b[2C⇥\x1b[1CTab\x1b[39m`
      )
    ]
  ])('accepts verified unaccepted ghost suggestion: %s', async (_name, frame) => {
    const screen = await paintRuledScreen(frame)
    expect(screen.hermesGhostSuggestionReady).toBe(true)
    expect(evaluateHermesScreen(screen)).toEqual({ kind: 'ready-strong' })
  })

  it.each([
    [
      'ordinary user draft (top statusbar)',
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[30;1H${READY_ROW}\x1b[31;1H${hermesTypedDraft('fix the failing test')}\x1b[31;24H`
    ],
    [
      'ordinary user draft (bottom statusbar)',
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[30;1H${hermesTypedDraft('fix the failing test')}\x1b[31;1H${READY_ROW}\x1b[30;24H`
    ],
    [
      'user literally typed text ending in ⇥ Tab (focused, cursor at end)',
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[30;1H${READY_ROW}\x1b[31;1H${hermesTypedDraft('Run the unit tests  ⇥ Tab')}\x1b[31;29H`
    ],
    [
      'user literally typed text ending in ⇥ Tab (bottom statusbar, focused, cursor at Home)',
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[30;1H${hermesTypedDraft('Run the unit tests  ⇥ Tab')}\x1b[31;1H${READY_ROW}\x1b[30;4H`
    ],
    [
      'user literally typed text ending in ⇥ Tab (unfocused with inverse caret at Home)',
      topStatusbarFrame(
        `${promptPrefix()}\x1b[38;5;230m\x1b[7mR\x1b[27mun the unit tests  ⇥ Tab\x1b[39m`
      )
    ],
    [
      'user literally typed text ending in ⇥ Tab (unfocused with inverse caret at end)',
      bottomStatusbarFrame(
        `${promptPrefix()}\x1b[38;5;230mRun the unit tests  ⇥ Tab\x1b[7m \x1b[27m\x1b[39m`
      )
    ],
    [
      'accepted suggestion turned into editable draft',
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[30;1H${READY_ROW}\x1b[31;1H${hermesTypedDraft('Run the unit tests')}\x1b[31;22H`
    ],
    [
      'mixed typed prefix followed by dim ⇥ Tab suffix',
      topStatusbarFrame(
        `${promptPrefix()}\x1b[38;5;230mRun the tests\x1b[2m  ⇥ Tab\x1b[22m\x1b[39m`
      )
    ],
    [
      'SGR dim-only text with hidden cursor (Hermes never uses SGR dim for placeholders)',
      topStatusbarFrame(`${promptPrefix()}\x1b[2mRun the unit tests  ⇥ Tab\x1b[22m`)
    ],
    [
      'SGR dim-only text with visible cursor parked at start',
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[30;1H${READY_ROW}\x1b[31;1H${promptPrefix()}\x1b[2mRun the unit tests  ⇥ Tab\x1b[22m\x1b[31;4H`
    ],
    [
      'inverse first cell over SGR dim text (fails closed against ambiguous inverse carets)',
      bottomStatusbarFrame(
        `${promptPrefix()}\x1b[7mR\x1b[27m\x1b[2mun the unit tests  ⇥ Tab\x1b[22m`
      )
    ],
    [
      'SGR dim text when visible cursor sits after typed text rather than at start',
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[30;1H${READY_ROW}\x1b[31;1H${promptPrefix()}\x1b[2mRun the unit tests  ⇥ Tab\x1b[22m\x1b[31;29H`
    ],
    [
      'ambiguous unstyled / NO_COLOR text ending in ⇥ Tab',
      topStatusbarFrame(' ❯ Run the unit tests  ⇥ Tab')
    ],
    [
      'unrecognized custom branding.prompt_symbol even with ghost styling',
      topStatusbarFrame(hermesHintChipSuggestion('Run the unit tests', 'λ'))
    ],
    [
      'extra leading space typed after prompt before ⇥ Tab',
      topStatusbarFrame(
        `${promptPrefix()} \x1b[48;5;178m\x1b[38;5;231mR\x1b[49m\x1b[38;5;178mun  ⇥ Tab\x1b[39m`
      )
    ],
    [
      'empty suggestion body before ⇥ Tab',
      topStatusbarFrame(
        `${promptPrefix()}\x1b[48;5;178m\x1b[38;5;231m \x1b[49m\x1b[38;5;178m ⇥ Tab\x1b[39m`
      )
    ],
    [
      'quoted ready + ghost suggestion above a real typed draft',
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[27;1H${READY_ROW}\x1b[28;1H${hermesHintChipSuggestion('Quoted')}\x1b[30;1H${READY_ROW}\x1b[31;1H${hermesTypedDraft('real draft')}\x1b[31;14H`
    ]
  ])('holds on real draft or ambiguous composer: %s', async (_name, frame) => {
    const screen = await paintRuledScreen(frame)
    expect(screen.hermesGhostSuggestionReady).toBeUndefined()
    expect(evaluateHermesScreen(screen)).toEqual({ kind: 'pending', quietForeground: 'closed' })
  })

  it('holds on wrapped multi-line composer text ending in ⇥ Tab', async () => {
    const longLine = `${'a'.repeat(42)}  ⇥ Tab`
    const screen = await paintRuledScreen(
      `\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H\x1b[8;1H${READY_ROW}\x1b[9;1H${promptPrefix()}\x1b[2m${longLine}\x1b[22m`,
      { cols: 40, rows: 12 }
    )
    expect(screen.hermesGhostSuggestionReady).toBeUndefined()
    expect(evaluateHermesScreen(screen)).toEqual({ kind: 'pending', quietForeground: 'closed' })
  })

  it('holds on busy, starting, approval prompt, and open picker states', async () => {
    // Busy spinner row
    const busyScreen = await paintRuledScreen(
      topStatusbarFrame(hermesHintChipSuggestion('Run tests'), BUSY_ROW)
    )
    expect(busyScreen.hermesGhostSuggestionReady).toBeUndefined()
    expect(evaluateHermesScreen(busyScreen)).toEqual({ kind: 'pending', quietForeground: 'closed' })

    // Starting row
    const startingScreen = await paintRuledScreen(
      topStatusbarFrame(hermesHintChipSuggestion('Run tests'), STARTING_ROW)
    )
    expect(startingScreen.hermesGhostSuggestionReady).toBeUndefined()
    expect(evaluateHermesScreen(startingScreen)).toEqual({
      kind: 'pending',
      quietForeground: 'closed'
    })

    // Approval prompt rendered below composer / replacing composer
    const approvalScreen = await paintRuledScreen(
      `\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H\x1b[28;1H${READY_ROW}\x1b[29;1H${hermesHintChipSuggestion('Run tests')}\x1b[30;1H Approve command: rm -rf tmp?\x1b[31;1H [y] Allow once  [a] Always  [n] Deny`
    )
    expect(approvalScreen.hermesGhostSuggestionReady).toBeUndefined()
    expect(evaluateHermesScreen(approvalScreen)).toEqual({
      kind: 'pending',
      quietForeground: 'closed'
    })

    // Even if a ready + ghost screen lingers, a fresh waiting approval hook holds delivery.
    const ghostScreen = await paintRuledScreen(
      topStatusbarFrame(hermesHintChipSuggestion('Run tests'))
    )
    expect(ghostScreen.hermesGhostSuggestionReady).toBe(true)
    expect(
      evaluateHermesScreen(ghostScreen, {
        firstPartyStatus: { state: 'waiting', updatedAt: FIXED_NOW }
      })
    ).toEqual({ kind: 'pending', quietForeground: 'closed' })

    // Fresh working status or working title returns working (holds tui-idle).
    expect(
      evaluateHermesScreen(ghostScreen, {
        firstPartyStatus: { state: 'working', updatedAt: FIXED_NOW }
      })
    ).toEqual({ kind: 'working' })
    expect(
      evaluateHermesScreen(ghostScreen, {
        pty: { lastAgentStatus: 'working', lastOscTitle: '⏳ session' }
      })
    ).toEqual({ kind: 'working' })

    // Plain-text screen without live cell verification never accepts ⇥ Tab.
    expect(
      evaluateHermesScreen({
        lines: ['─ ready │ fake model │ 0s │ voice off', '❯ Run the unit tests  ⇥ Tab'],
        alternateScreen: true
      })
    ).toEqual({ kind: 'pending', quietForeground: 'closed' })

    // Real captured Hermes model picker still holds.
    const pickerCapture = readFileSync(join(FIXTURES_DIR, 'hermes-model-picker.txt'), 'utf8')
    const pickerScreen = await paintRuledScreen(pickerCapture)
    expect(pickerScreen.hermesGhostSuggestionReady).toBeUndefined()
    expect(evaluateHermesScreen(pickerScreen)).toEqual({
      kind: 'pending',
      quietForeground: 'closed'
    })
  })

  it('holds when the verified ghost suggestion only comes from a stale (uncaught-up) ruled screen', async () => {
    const staleVerified = await paintRuledScreen(
      topStatusbarFrame(hermesHintChipSuggestion('Run the unit tests'))
    )
    expect(staleVerified.hermesGhostSuggestionReady).toBe(true)
    // Pending queued writes or an active ?2026h synchronized redraw make readCaughtUpRuledScreen return null.
    expect(evaluateHermesScreen(staleVerified, { caughtUpScreen: null })).toEqual({
      kind: 'pending',
      quietForeground: 'closed'
    })
  })

  it('restores reattached idle only after a fresh caught-up paint verifies the Hermes ghost suggestion', async () => {
    const verified = await paintRuledScreen(
      topStatusbarFrame(hermesHintChipSuggestion('Run the unit tests'))
    )
    let paintedSinceReattach = false
    let screen: RuledScreen | null = verified
    const requestRepaint = vi.fn()
    const applyIdle = vi.fn()

    restoreFromReattachedReadyScreen({
      agent: 'hermes',
      readScreen: () => screen,
      readOutputClockAt: () => FIXED_NOW,
      hasPaintedSinceReattach: () => paintedSinceReattach,
      requestRepaint,
      isCurrent: () => true,
      applyIdle
    })
    // Pre-reattach retained frame must not restore idle before the live process repaints.
    expect(applyIdle).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(requestRepaint).toHaveBeenCalledTimes(1)
    expect(applyIdle).not.toHaveBeenCalled()

    // An unverified typed draft after repaint still holds.
    screen = await paintRuledScreen(
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[30;1H${READY_ROW}\x1b[31;1H${hermesTypedDraft('Run the unit tests  ⇥ Tab')}\x1b[31;29H`
    )
    paintedSinceReattach = true
    await vi.advanceTimersByTimeAsync(3_000)
    expect(applyIdle).not.toHaveBeenCalled()

    // Once a fresh caught-up paint shows a verified ghost suggestion, idle restores immediately.
    screen = verified
    restoreFromReattachedReadyScreen({
      agent: 'hermes',
      readScreen: () => screen,
      readOutputClockAt: () => FIXED_NOW,
      hasPaintedSinceReattach: () => true,
      requestRepaint,
      isCurrent: () => true,
      applyIdle
    })
    expect(applyIdle).toHaveBeenCalledTimes(1)
  })

  it('clears a stale tail block only when the ghost suggestion is cell-verified', async () => {
    const staleTail = 'Do you trust the files in this folder?\n1. Yes, proceed\n2. No'
    const verified = await paintRuledScreen(
      topStatusbarFrame(hermesHintChipSuggestion('Run the unit tests'))
    )
    expect(liveTextClearingBlockedTail('hermes', verified, staleTail)).not.toBeNull()

    const unverified = await paintRuledScreen(
      `\x1b[?1049h\x1b[?25h\x1b[2J\x1b[H\x1b[30;1H${READY_ROW}\x1b[31;1H${hermesTypedDraft('Run the unit tests  ⇥ Tab')}\x1b[31;29H`
    )
    expect(liveTextClearingBlockedTail('hermes', unverified, staleTail)).toBeNull()
  })

  it.each(['hermes-0-22-statusbar-bottom', 'hermes-0-22-profile-prompt'])(
    'preserves readiness across all stages of real capture %s',
    async (fixtureName) => {
      const raw = readFileSync(join(FIXTURES_DIR, `${fixtureName}.txt`))
      const meta = z
        .object({
          cols: z.number(),
          rows: z.number(),
          stages: z.record(z.string(), z.number())
        })
        .parse(JSON.parse(readFileSync(join(FIXTURES_DIR, `${fixtureName}.meta.json`), 'utf8')))

      const readyStages = new Set(['initial', 'completed'])
      for (const [stage, offset] of Object.entries(meta.stages)) {
        if (stage === 'end') {
          continue
        }
        const screen = await paintRuledScreen(raw.subarray(0, offset).toString('utf8'), {
          cols: meta.cols,
          rows: meta.rows
        })
        expect(evaluateHermesScreen(screen), `${fixtureName}:${stage}`).toEqual(
          readyStages.has(stage)
            ? { kind: 'ready-strong' }
            : { kind: 'pending', quietForeground: 'closed' }
        )
      }
    }
  )
})
