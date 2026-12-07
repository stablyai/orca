import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { visibleNonBlankTerminalLines } from '../output/tail/terminal-tail-read'
import {
  hasAntigravityUnexpectedComposerText,
  hasCachedUnexpectedLaunchComposerText
} from './launch-unexpected-composer-text'
import { evaluateTuiIdle, type TuiIdleEvaluationInput } from './tui-idle-evidence'

const FIXTURES_DIR = join(__dirname, '../../__fixtures__')
const NOW = 1_700_000_000_000

afterEach(() => {
  vi.useRealTimers()
})

async function replayFixtureLines(name: string): Promise<string[]> {
  const emulator = new HeadlessEmulator({ cols: 120, rows: 40, scrollback: 0 })
  try {
    await emulator.write(readFileSync(join(FIXTURES_DIR, name), 'utf8'))
    return visibleNonBlankTerminalLines(emulator.getVisibleLines())
  } finally {
    emulator.dispose()
  }
}

const recordAt = (agoMs: number) => ({
  lastAgentStatus: null,
  lastOutputAt: NOW - agoMs,
  lastOscTitle: 'Antigravity'
})

const evalLaunch = (overrides: Partial<TuiIdleEvaluationInput> = {}) =>
  evaluateTuiIdle({
    record: recordAt(10_000),
    readTailBlockedReason: () => null,
    readPositiveBodyEvidence: () => false,
    readQuietReadyBodyEvidence: () => false,
    readAgentRuleVerdict: () => ({ ruleId: 'composer_not_shown', state: 'hold' }),
    readScreenInputVeto: () => false,
    readProgramSignInWaitScreen: () => false,
    readLaunchUnexpectedComposerText: () => true,
    titleObservedAtEpochMs: NOW - 10_000,
    agent: 'antigravity',
    firstPartyStatus: null,
    quiescenceMs: 1_500,
    launchReadiness: true,
    ...overrides
  })

describe('launch unexpected composer text detection', () => {
  it('flags leaked OSC 11 text and unsent drafts while ignoring empty, mode-hint, dialog, and busy screens', async () => {
    const r = '─'.repeat(80)
    const inline: [string[], boolean][] = [
      [[r, '> ]11;rgb:0a0a/0e0e/1414', r, 'Gemini'], true],
      [[r, '>', r, '? for shortcuts'], false],
      [[r, '> Accept-edits mode: edit files directly', r], false]
    ]
    for (const [lines, expected] of inline) {
      expect(hasAntigravityUnexpectedComposerText(lines)).toBe(expected)
    }
    // Every captured antigravity fixture except the explicit unsent-draft capture must read false.
    const draftFixtures = new Set(['antigravity-1-4-11-draft-with-background-task.txt'])
    for (const name of readdirSync(FIXTURES_DIR)
      .filter((file) => file.startsWith('antigravity-') && file.endsWith('.txt'))
      .sort()) {
      expect(hasAntigravityUnexpectedComposerText(await replayFixtureLines(name)), name).toBe(
        draftFixtures.has(name)
      )
    }
  })

  it('blocks only quiet launch-readiness waits and clears once the composer is empty', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const blocked = { kind: 'blocked', reason: 'agent-unexpected-composer-text' }
    const pending = { kind: 'pending', quietForeground: 'closed' }
    const idle = {
      state: 'done' as const,
      updatedAt: NOW,
      programAtRest: true,
      sessionBoundary: true
    }
    expect(evalLaunch()).toEqual(blocked)
    expect(evalLaunch({ launchReadiness: false })).toEqual(pending)
    expect(evalLaunch({ record: recordAt(0) })).toEqual(pending)
    expect(evalLaunch({ firstPartyStatus: idle })).toEqual(blocked)
    expect(evalLaunch({ firstPartyStatus: idle, record: recordAt(0) })).toEqual(pending)
    expect(
      evalLaunch({
        readQuietReadyBodyEvidence: () => true,
        readLaunchUnexpectedComposerText: () => false
      })
    ).toEqual({ kind: 'ready-strong' })
  })

  it('caches per (outputSequence, cols, rows, agent) so quiet stalled polls scan once', () => {
    const state = { outputSequence: 42 }
    let screenReads = 0
    let typedReads = 0
    const check = (agent: 'antigravity' | 'claude', cols = 120) =>
      hasCachedUnexpectedLaunchComposerText({
        state,
        appliedSize: { cols, rows: 40 },
        ptyOutputSequence: 42,
        awaitingUserInput: false,
        agent,
        readScreenLines: () => {
          screenReads += 1
          return ['Antigravity CLI']
        },
        readTypedText: () => {
          typedReads += 1
          return ''
        }
      })
    expect([check('antigravity'), check('antigravity'), screenReads]).toEqual([false, false, 1])
    expect([check('antigravity', 80), screenReads]).toEqual([false, 2])
    expect([check('claude'), check('claude'), typedReads]).toEqual([false, false, 1])
  })
})
