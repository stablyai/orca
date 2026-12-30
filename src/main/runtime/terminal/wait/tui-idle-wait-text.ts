import { trimTerminalPartialLine } from '../output/tail/terminal-tail-partial-line'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  compiledFromActiveAgentStateRules,
  getActiveAgentStateRules
} from '../../agent-state-rules/active-agent-state-rules'
import { readyAnchorTraces } from '../../agent-state-rules/agent-state-text-anchors'
import { findTerminalWaitBlockedSignal } from '../../agent-state-rules/blocked-text-layer'
import type { LineTest } from '../output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { SIGNING_IN_TAIL_LITERALS } from './antigravity-readiness-screen'
import { SIGN_IN_WAIT_SCREEN_MARKERS } from './program-sign-in-screen'
import { MUSE_HEADER } from './terminal-wait-detection'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { askingText, type AskWaitText, type WaitTailText } from './wait-text-questions'

// Covers the live blocked window (12 lines) and an announcement card above agy's composer (20).
const RECENT_LINES = 32

const OTHER_EVIDENCE = [...SIGNING_IN_TAIL_LITERALS, ...SIGN_IN_WAIT_SCREEN_MARKERS, MUSE_HEADER]

const readyLineTests = compiledFromActiveAgentStateRules(() => {
  const traces = readyAnchorTraces()
  const otherEvidence: LineTest = (line) => OTHER_EVIDENCE.some((text) => line.includes(text))
  const tests = traces.flatMap(({ start, needs, excludes }) => [start, ...needs, ...excludes])
  return { traces, otherEvidence, tests: [otherEvidence, ...tests] }
})

type WaitTailRecord = Pick<
  RuntimePtyWorktreeRecord,
  'tailBuffer' | 'tailPartialLine' | 'tailPreview'
>

/** Whether lines above the recent ones could make the pane look ready or signing in. */
function olderLinesMayCount(pty: WaitTailRecord, agent: TuiAgent | null): boolean {
  // Antigravity's evidence also reads composer rules, which any agent's tail can hold.
  if (agent === 'antigravity') {
    return true
  }
  const { traces, otherEvidence, tests } = readyLineTests()
  const partial = trimTerminalPartialLine(pty.tailPartialLine).trim().toLowerCase()
  const inRing = pty.tailBuffer.lastMatches(tests)
  const lastLine = new Map(
    tests.map((test, index) => [test, test(partial) ? Number.POSITIVE_INFINITY : inRing[index]!])
  )
  // Sign-in and Muse text speaks only for a pane that could be running agy or Muse.
  if ((agent === null || agent === 'muse') && lastLine.get(otherEvidence)! >= 0) {
    return true
  }
  return traces.some(({ start, needs, excludes }) => {
    const startLine = lastLine.get(start)!
    return (
      startLine >= 0 &&
      needs.every((test) => lastLine.get(test)! >= startLine) &&
      excludes.every((test) => lastLine.get(test)! <= startLine)
    )
  })
}

/** The wait text for tui-idle evidence: just the recent lines when those rank as the whole 256 KB tail would. */
function readTuiIdleWaitText(pty: WaitTailRecord, agent: TuiAgent | null, recent: string): string {
  return olderLinesMayCount(pty, agent) ||
    findTerminalWaitBlockedSignal(recent.toLowerCase()) !== null
    ? readTerminalWaitText(pty)
    : recent
}

/** What the answers below were read from; any difference retires them. */
function tailVersion(pty: WaitTailRecord, agent: TuiAgent | null): readonly unknown[] {
  const { tailBuffer, tailPartialLine, tailPreview } = pty
  return [
    tailBuffer,
    tailBuffer.revision,
    tailPartialLine,
    tailPreview,
    agent,
    getActiveAgentStateRules().files
  ]
}

type Answers = Map<unknown, unknown>

// Answers only, never the text: that would hold 256 KB per waited pane.
const keptAnswers = new WeakMap<
  WaitTailRecord,
  { version: readonly unknown[]; tail: Answers; recent: Answers }
>()

function keeping(answers: Answers, ask: AskWaitText): AskWaitText {
  return <T>(question: (normalized: string) => T): T => {
    if (!answers.has(question)) {
      answers.set(question, ask(question))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the entry under this question holds the T it returned.
    return answers.get(question) as T
  }
}

/** The pane's tui-idle wait text, scanned once per question until the pane prints again. */
export function readTuiIdleTail(pty: WaitTailRecord, agent: TuiAgent | null): WaitTailText {
  const version = tailVersion(pty, agent)
  let kept = keptAnswers.get(pty)
  if (!kept || kept.version.some((part, index) => part !== version[index])) {
    kept = { version, tail: new Map(), recent: new Map() }
    keptAnswers.set(pty, kept)
  }
  let recentText: string | undefined
  const readRecent = () => (recentText ??= readRecentWaitText(pty) || readTerminalWaitText(pty))
  const readTail = () => readTuiIdleWaitText(pty, agent, readRecent())
  return {
    ask: keeping(kept.tail, askingText(readTail)),
    askRecent: keeping(kept.recent, askingText(readRecent)),
    readRecent
  }
}

function readRecentWaitText({ tailBuffer, tailPartialLine }: WaitTailRecord): string {
  const partial = trimTerminalPartialLine(tailPartialLine).trim()
  const recent = partial.length > 0 ? [partial] : []
  for (let index = tailBuffer.length - 1; index >= 0 && recent.length < RECENT_LINES; index -= 1) {
    const line = tailBuffer.at(index).trim()
    if (line.length > 0) {
      recent.push(line)
    }
  }
  return recent.toReversed().join('\n')
}
