// @vitest-environment happy-dom
// Perf contract (#71605): trailing step comes from the run's own header, formats only when facts change,
// and clock ticks wake only the duration leaf.
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../shared/native-chat/native-chat-types'
import * as header from '../../../../../../shared/native-chat/tools/native-chat-tool-run-header'
import * as activity from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import * as liveStep from '../../../../../../shared/native-chat/tools/native-chat-live-step'
import * as duration from '../../../../../../shared/native-chat/transcript/turns/native-chat-duration'
import * as lineView from '../../../../../../shared/native-chat/tools/native-chat-tool-line-view'
import * as runLabel from './native-chat-tool-run-label'
import { buildNativeChatTranscript } from '../../conversation/slots/native-chat-transcript-slots'
import { useNativeChatTranscriptSlots } from '../../conversation/slots/use-native-chat-transcript-slots'
import { NativeChatToolRun } from './NativeChatToolRun'

vi.mock('../../../../../../shared/native-chat/tools/native-chat-tool-run-header', { spy: true })
vi.mock('../../../../../../shared/native-chat/tools/native-chat-tool-activity', { spy: true })
vi.mock('../../../../../../shared/native-chat/tools/native-chat-live-step', { spy: true })
vi.mock('../../../../../../shared/native-chat/transcript/turns/native-chat-duration', { spy: true })
vi.mock('../../../../../../shared/native-chat/tools/native-chat-tool-line-view', { spy: true })
vi.mock('./native-chat-tool-run-label', { spy: true })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const STARTED_AT = 1_700_000_000_000
const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms))
const n = (m: { mock: { calls: unknown[] } }) => m.mock.calls.length
const repeat = <T>(k: number, fn: () => T) => Array.from({ length: k }, fn)
const headerMock = vi.mocked(header.nativeChatToolRunHeader)
const factsMock = vi.mocked(liveStep.nativeChatLiveStepFacts)
const trailingMock = vi.mocked(liveStep.nativeChatTrailingRunLive)
const durationMock = vi.mocked(duration.formatNativeChatDuration)
const CALL = { type: 'tool-call', name: 'shell' } as const
function cmd(callId: string, command: string, state: 'running' | 'completed') {
  return { ...CALL, input: { command }, callId, state, startedAt: STARTED_AT }
}
const LIVE = cmd('live', 'npm test', 'running')
const done = (callId: string): NativeChatBlock[] => [
  cmd(callId, 'ls', 'completed'),
  { type: 'tool-result', output: 'ok', callId }
]
const txt = (text: string): NativeChatBlock => ({ type: 'text', text })
const row = (id: string, role: 'user' | 'assistant', blocks: NativeChatBlock[]) =>
  ({ id, role, blocks, timestamp: 1, source: 'transcript' }) satisfies NativeChatMessage
function transcript(rows: number, live: NativeChatBlock = LIVE) {
  const out: NativeChatMessage[] = []
  for (let i = 0; out.length < rows - 2; i++) {
    out.push(row(`a${i}`, 'user', [txt(`Q${i}`)]), row(`r${i}`, 'assistant', done(`c${i}`)))
  }
  return [...out, row('ask-live', 'user', [txt('Run')]), row('run-live', 'assistant', [live])]
}
const slotInput = (messages: NativeChatMessage[]) => {
  const turnKeys = messages.map((_, i) => `turn-${Math.floor(i / 2)}`)
  return {
    messages,
    structureMessages: messages,
    turnKeys,
    liveTurnKey: turnKeys.at(-1),
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set<string>(),
    isWorking: true,
    lifecycleWorking: true,
    line: { tailRow: 'activity' as const, thinking: false }
  }
}
const wordSpies = (['row', 'detail'] as const).map((k) =>
  vi.spyOn(runLabel.NATIVE_CHAT_LIVE_STEP_WORDS, k)
)
const formats = () => wordSpies.reduce((sum, s) => sum + s.mock.calls.length, 0)
const RUN = { activeTurnIsWorking: true, trailing: true, disclosureId: 'run-live' } as const
function renderRun(blocks: NativeChatBlock[], open = false) {
  const el = (b: NativeChatBlock[]) => {
    const run = createElement(NativeChatToolRun, { ...RUN, blocks: b, expandSignal: open })
    return createElement(TooltipProvider, null, run)
  }
  const view = render(el(blocks))
  return { ...view, update: (b: NativeChatBlock[]) => view.rerender(el(b)) }
}

// A lone running call reads as its own row; two keep the counted run sentence.
const CATEGORY_CASES: [string, Record<string, unknown>, string, string][] = [
  ['Read', { file_path: '/w/notes.log' }, 'Reading notes.log', 'Reading 2 files · notes.log'],
  ['Grep', { pattern: 'TODO' }, 'Searching TODO', 'Searching 2 times · TODO'],
  ['list_dir', { path: '/w/src' }, 'Listing /w/src', 'Listing 2 directories · src'],
  ['Bash', { command: 'echo first' }, 'Running echo first', 'Running 2 commands · echo first'],
  ['Bash', { command: 'orca browser goto x.dev' }, 'Running orca', 'Using the browser 2 times'],
  ['Edit', { file_path: '/w/greet.py' }, 'Editing greet.py', 'Editing 2 files · greet.py'],
  ['WebSearch', { query: 'ts' }, 'Searching the web ts', 'Searching the web 2 times · ts'],
  ['WebFetch', { url: 'https://example.com' }, 'Fetching example.com', 'Searching the web 2 times'],
  ['mcp__linear__create_issue', { title: 'Bug' }, 'Linear / create issue', 'Using 2 integrations'],
  ['Task', { description: 'Explore' }, 'Subagent Explore', 'Running 2 agents'],
  ['TodoWrite', { todos: [] }, 'TodoWrite', 'Updating the plan 2 times'],
  ['custom_tool', { id: 'x' }, 'custom_tool', 'Using 2 tools']
]
it('names a lone running call itself and counts two across all 12 categories', () => {
  const label = (cs: Parameters<typeof header.nativeChatLiveStepOf>[0]) => {
    const facts = liveStep.nativeChatLiveStepFacts(header.nativeChatLiveStepOf(cs)!)
    return liveStep.nativeChatLiveStepLabel(facts, runLabel.NATIVE_CHAT_LIVE_STEP_WORDS)
  }
  for (const [name, input, one, two] of CATEGORY_CASES) {
    const a = { ...CALL, name, input, callId: 'a', state: 'running' as const }
    expect(label([a]).startsWith(one)).toBe(true)
    expect(label([a, { ...a, callId: 'b' }]).startsWith(two)).toBe(true)
  }
})

it('derives the trailing step with the same work at 300, 3k and 30k rows', () => {
  const counts = [300, 3_000, 30_000].map((rows) => {
    vi.clearAllMocks()
    const built = buildNativeChatTranscript(slotInput(transcript(rows)))
    expect(built.trailingRunLive).toBe('step')
    const tail = built.slots.at(-1)
    renderRun(tail?.kind === 'message' ? tail.message.blocks : []).unmount()
    return [n(headerMock), n(factsMock), formats()]
  })
  expect(counts).toEqual(repeat(3, () => [2, 1, 1]))
  const sum = (c: number[]) => c.reduce((a, b) => a + b, 0)
  console.info(
    `scale=src/renderer/src/components/native-chat/tools/runs/native-chat-live-step.performance.test.ts@3000:${sum(counts[1]!)},30000:${sum(counts[2]!)}`
  )
})

it('formats nothing while output grows, once for corrected input, and O(1) across group size', () => {
  const view = renderRun([LIVE])
  vi.clearAllMocks()
  for (let i = 0, output = ''; i < 50; i++) {
    output += `line ${i}\n`
    view.update([{ ...LIVE }, { type: 'tool-result', output, callId: 'live' }])
  }
  expect(formats()).toBe(0)
  expect(vi.mocked(activity.describeLatestToolCall)).not.toHaveBeenCalled()
  expect(vi.mocked(runLabel.nativeChatToolRunSentence)).not.toHaveBeenCalled()
  view.update([cmd('live', 'npm run test:unit', 'running')])
  expect(formats()).toBe(1)
  view.unmount()
  const groupCounts = [10, 100, 1_000].map((size) => {
    vi.clearAllMocks()
    const settled = Array.from({ length: size }, (_, i) => cmd(`d${i}`, `echo ${i}`, 'completed'))
    const blocks = [...settled, LIVE]
    const v = renderRun(blocks)
    v.update(blocks)
    v.unmount()
    return [n(factsMock), formats()]
  })
  expect(groupCounts).toEqual(repeat(3, () => [1, 1]))
})

it('shows no clock without a start, names open running rows by call, and wakes only the clock leaf on ticks', () => {
  const textOf = (v: ReturnType<typeof renderRun>) => v.container.textContent ?? ''
  const { startedAt: _omit, ...plain } = LIVE
  const noStart = renderRun([plain])
  expect([textOf(noStart), n(headerMock), n(durationMock)]).toEqual(['Running npm test', 1, 0])
  noStart.unmount()
  vi.useFakeTimers({ now: STARTED_AT })
  const tickMinute = () => {
    vi.clearAllMocks()
    repeat(60, () => tick(1_000))
    expect([n(headerMock), n(factsMock), formats(), n(durationMock)]).toEqual([0, 0, 0, 60])
  }
  const closed = renderRun([LIVE])
  expect(textOf(closed)).toBe('Running npm test')
  tick(999)
  expect(textOf(closed)).toBe('Running npm test')
  tick(1)
  expect(textOf(closed)).toBe('Running npm test · 1s')
  tickMinute()
  expect(textOf(closed)).toBe('Running npm test · 1m 1s')
  expect(vi.mocked(runLabel.nativeChatToolRunSentence)).not.toHaveBeenCalled()
  closed.unmount()
  vi.setSystemTime(STARTED_AT + 4_000)
  const openLabels = (b: NativeChatBlock) => {
    const v = renderRun([b], true)
    v.container.querySelectorAll('.sr-only').forEach((el) => el.remove())
    const btns = [...v.container.querySelectorAll('button')].map((el) => el.textContent)
    v.unmount()
    return [btns[0], btns.at(-1)]
  }
  const read = { ...LIVE, callId: 'r', name: 'Read', input: { file_path: '/repo/notes.log' } }
  expect(openLabels(read)).toEqual(['Reading 1 file', 'Reading notes.log · 4s'])
  expect(openLabels(LIVE)).toEqual(['Running 1 command', 'Running npm test · 4s'])
  vi.setSystemTime(STARTED_AT)
  const blocks: NativeChatBlock[] = [...done('done'), LIVE]
  const open = renderRun(blocks, true)
  tick(2_000)
  const headerRow = open.container.querySelector('[data-native-chat-tool-run-state]')
  expect(open.container.firstElementChild?.firstElementChild?.contains(headerRow)).toBe(true)
  expect(headerRow?.textContent).not.toContain('npm test')
  expect(textOf(open).match(/npm test/g)).toHaveLength(1)
  expect(textOf(open)).toContain('Running npm test · 2s')
  tickMinute()
  expect(textOf(open)).toContain('Running npm test · 1m 2s')
  expect(vi.mocked(lineView.nativeChatToolLineView)).not.toHaveBeenCalled()
  open.update([...blocks.slice(0, 2), cmd('live', 'npm test', 'completed')])
  expect(textOf(open)).not.toContain('Running npm test')
})

it('streams 100 reply frames with one render each, zero trailing-run derivations and one liveLine identity', () => {
  vi.useFakeTimers({ now: STARTED_AT })
  const counts = [300, 3_000, 30_000].map((rows) => {
    const structure = transcript(rows, txt('Here'))
    const base = structure.slice(0, -1)
    const stable = slotInput(structure)
    let renders = 0
    const view = renderHook(
      (messages: NativeChatMessage[]) => {
        renders += 1
        return useNativeChatTranscriptSlots({ ...stable, messages })
      },
      { initialProps: structure }
    )
    const mounted = renders
    vi.clearAllMocks()
    const lines = new Set<unknown>()
    for (let i = 0, text = 'Here'; i < 100; i++) {
      text += ` word${i}`
      view.rerender([...base, row('run-live', 'assistant', [txt(text)])])
      tick(100)
      lines.add(view.result.current.liveLine)
    }
    const cur = () => view.result.current.liveLine
    const out = [n(trailingMock), n(headerMock), lines.size, cur() !== null, renders - mounted]
    tick(1_300)
    const gap = cur() === null
    tick(100)
    const held = gap && cur() !== null
    view.unmount()
    return [...out, held]
  })
  expect(counts).toEqual(repeat(3, () => [0, 0, 1, false, 100, true]))
})
