// @vitest-environment happy-dom
// Perf contract (#71605): trailing step comes from the run's own header, formats only when facts change,
// and clock ticks wake only the duration leaf.
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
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
const calls = (m: { mock: { calls: unknown[] } }) => m.mock.calls.length
const repeat = <T>(n: number, fn: () => T) => Array.from({ length: n }, fn)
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

const wordSpies = (['runningPreview', 'editing', 'detail'] as const).map((k) =>
  vi.spyOn(runLabel.NATIVE_CHAT_LIVE_STEP_WORDS, k)
)
const formats = () => wordSpies.reduce((sum, s) => sum + s.mock.calls.length, 0)
const RUN = { activeTurnIsWorking: true, trailing: true, disclosureId: 'run-live' } as const

function renderRun(blocks: NativeChatBlock[], open = false) {
  const el = (b: NativeChatBlock[]) =>
    createElement(NativeChatToolRun, { ...RUN, blocks: b, expandSignal: open })
  const view = render(el(blocks))
  return { ...view, update: (b: NativeChatBlock[]) => view.rerender(el(b)) }
}

it('derives the trailing step with the same work at 300, 3k and 30k rows', () => {
  const counts = [300, 3_000, 30_000].map((rows) => {
    vi.clearAllMocks()
    const built = buildNativeChatTranscript(slotInput(transcript(rows)))
    expect(built.trailingRunLive).toBe('step')
    const tail = built.slots.at(-1)
    renderRun(tail?.kind === 'message' ? tail.message.blocks : []).unmount()
    return [calls(headerMock), calls(factsMock), formats()]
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
  let output = ''
  for (let i = 0; i < 50; i++) {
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
    return [calls(factsMock), formats()]
  })
  expect(groupCounts).toEqual(repeat(3, () => [1, 1]))
})

it('shows no clock without a start, and wakes only the duration leaf on ticks in closed and open runs', () => {
  const textOf = (v: ReturnType<typeof renderRun>) => v.container.textContent ?? ''
  const noStart = renderRun([
    { ...CALL, input: { command: 'npm test' }, callId: 'live', state: 'running' }
  ])
  expect(textOf(noStart)).toBe('Running npm test')
  expect([calls(headerMock), calls(durationMock)]).toEqual([1, 0])
  noStart.unmount()

  vi.useFakeTimers({ now: STARTED_AT })
  const tickMinute = () => {
    vi.clearAllMocks()
    repeat(60, () => tick(1_000))
    const actual = [calls(headerMock), calls(factsMock), formats(), calls(durationMock)]
    expect(actual).toEqual([0, 0, 0, 60])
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
    let text = 'Here'
    for (let i = 0; i < 100; i++) {
      text += ` word${i}`
      view.rerender([...base, row('run-live', 'assistant', [txt(text)])])
      tick(100)
      lines.add(view.result.current.liveLine)
    }
    const cur = () => view.result.current.liveLine
    const out = [
      calls(trailingMock),
      calls(headerMock),
      lines.size,
      cur() !== null,
      renders - mounted
    ]
    tick(1_300)
    const before = cur()
    tick(100)
    const held = before === null && cur() !== null
    view.unmount()
    return [...out, held]
  })
  expect(counts).toEqual(repeat(3, () => [0, 0, 1, false, 100, true]))
  console.info(`streamed reply frames at 300/3k/30k rows: ${JSON.stringify(counts)}`)
})
