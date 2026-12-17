// @vitest-environment happy-dom
// Perf contract (#71605) for the live step line: the step comes from the trailing run's own header, formats
// only when its facts change, and a clock tick wakes only the duration leaf.
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatTimedToolCallBlock
} from '../../../../../../shared/native-chat/native-chat-types'
import * as header from '../../../../../../shared/native-chat/tools/native-chat-tool-run-header'
import * as activity from '../../../../../../shared/native-chat/tools/native-chat-tool-activity'
import * as liveStep from '../../../../../../shared/native-chat/tools/native-chat-live-step'
import * as duration from '../../../../../../shared/native-chat/transcript/turns/native-chat-duration'
import * as runLabel from './native-chat-tool-run-label'
import * as lineView from '../../../../../../shared/native-chat/tools/native-chat-tool-line-view'
import { buildNativeChatTranscript } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatToolRun } from './NativeChatToolRun'
import { useNativeChatTranscriptSlots } from '../../conversation/slots/use-native-chat-transcript-slots'

vi.mock('../../../../../../shared/native-chat/tools/native-chat-tool-run-header', { spy: true })
vi.mock('../../../../../../shared/native-chat/tools/native-chat-tool-activity', { spy: true })
vi.mock('../../../../../../shared/native-chat/tools/native-chat-live-step', { spy: true })
vi.mock('../../../../../../shared/native-chat/transcript/turns/native-chat-duration', { spy: true })
vi.mock('../../../../../../shared/native-chat/tools/native-chat-tool-line-view', { spy: true })
vi.mock('./native-chat-tool-run-label', {
  spy: true
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const STARTED_AT = 1_700_000_000_000

function command(
  callId: string,
  text: string,
  state: 'running' | 'completed',
  startedAt: number | null = STARTED_AT
): NativeChatTimedToolCallBlock {
  return {
    type: 'tool-call',
    name: 'shell',
    input: { command: text },
    callId,
    state,
    ...(startedAt !== null ? { startedAt } : {})
  }
}

const row = (id: string, role: 'user' | 'assistant', blocks: NativeChatBlock[]) =>
  ({ id, role, blocks, timestamp: 1, source: 'transcript' }) satisfies NativeChatMessage

/** Settled turns that each ran a command, then one live turn running `npm test`. */
function transcript(rows: number): NativeChatMessage[] {
  const messages: NativeChatMessage[] = []
  for (let turn = 0; messages.length < rows - 2; turn++) {
    messages.push(row(`ask-${turn}`, 'user', [{ type: 'text', text: `Question ${turn}` }]))
    messages.push(
      row(`run-${turn}`, 'assistant', [
        command(`call-${turn}`, 'ls', 'completed'),
        { type: 'tool-result', output: 'ok', callId: `call-${turn}` }
      ])
    )
  }
  messages.push(row('ask-live', 'user', [{ type: 'text', text: 'Run the tests' }]))
  messages.push(row('run-live', 'assistant', [command('live', 'npm test', 'running')]))
  return messages
}

function build(messages: NativeChatMessage[]) {
  const turnKeys = messages.map((_, index) => `turn-${Math.floor(index / 2)}`)
  return buildNativeChatTranscript({
    messages,
    turnKeys,
    liveTurnKey: turnKeys.at(-1),
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set<string>(),
    isWorking: true,
    lifecycleWorking: true
  })
}

const words = runLabel.NATIVE_CHAT_LIVE_STEP_WORDS
function formats(): number {
  return (
    vi.mocked(words.runningPreview).mock.calls.length +
    vi.mocked(words.editing).mock.calls.length +
    vi.mocked(words.detail).mock.calls.length
  )
}
for (const key of ['runningPreview', 'editing', 'detail'] as const) {
  vi.spyOn(words, key)
}

function renderRun(blocks: NativeChatBlock[], open = false) {
  const props = (next: NativeChatBlock[]) => ({
    blocks: next,
    expandSignal: open,
    activeTurnIsWorking: true,
    trailing: true,
    disclosureId: 'run-live'
  })
  const view = render(createElement(NativeChatToolRun, props(blocks)))
  return {
    ...view,
    update: (next: NativeChatBlock[]) =>
      view.rerender(createElement(NativeChatToolRun, props(next)))
  }
}

it('derives the trailing step with the same work at 300, 3k and 30k rows', () => {
  const counts = [300, 3_000, 30_000].map((rows) => {
    vi.clearAllMocks()
    const built = build(transcript(rows))
    expect(built.trailingRunLive).toBe('step')
    const tail = built.slots.at(-1)
    renderRun(tail?.kind === 'message' ? tail.message.blocks : []).unmount()
    return {
      headers: vi.mocked(header.nativeChatToolRunHeader).mock.calls.length,
      facts: vi.mocked(liveStep.nativeChatLiveStepFacts).mock.calls.length,
      formats: formats()
    }
  })
  expect(counts[0]).toEqual({ headers: 2, facts: 1, formats: 1 })
  expect(counts[1]).toEqual(counts[0])
  expect(counts[2]).toEqual(counts[0])
  const total = ({ headers, facts, formats: f }: (typeof counts)[number]) => headers + facts + f
  console.info(
    `scale=src/renderer/src/components/native-chat/tools/runs/native-chat-live-step.performance.test.ts@3000:${total(counts[1]!)},30000:${total(counts[2]!)}`
  )
})

it('formats nothing while output grows, and once for corrected input', () => {
  const view = renderRun([command('live', 'npm test', 'running')])
  vi.clearAllMocks()
  let output = ''
  for (let chunk = 0; chunk < 50; chunk++) {
    output += `line ${chunk}\n`
    // Output revisions arrive as fresh objects with equal facts.
    view.update([
      command('live', 'npm test', 'running'),
      { type: 'tool-result', output, callId: 'live' }
    ])
  }
  expect(formats()).toBe(0)
  expect(vi.mocked(activity.describeLatestToolCall)).not.toHaveBeenCalled()
  expect(vi.mocked(runLabel.nativeChatToolRunSentence)).not.toHaveBeenCalled()
  view.update([command('live', 'npm run test:unit', 'running')])
  expect(formats()).toBe(1)
})

it('formats a long no-prose group the same as a short one', () => {
  const counts = [10, 100, 1_000].map((size) => {
    vi.clearAllMocks()
    const settled = Array.from({ length: size }, (_, index) =>
      command(`done-${index}`, `echo ${index}`, 'completed')
    )
    const blocks = [...settled, command('live', 'npm test', 'running')]
    const view = renderRun(blocks)
    // A re-render without a structure change derives nothing.
    view.update(blocks)
    view.unmount()
    return {
      facts: vi.mocked(liveStep.nativeChatLiveStepFacts).mock.calls.length,
      formats: formats()
    }
  })
  expect(counts).toEqual([
    { facts: 1, formats: 1 },
    { facts: 1, formats: 1 },
    { facts: 1, formats: 1 }
  ])
})

it('shows no clock and walks nothing for a call without a start', () => {
  const view = renderRun([command('live', 'npm test', 'running', null)])
  expect(view.container.textContent).toBe('Running npm test')
  expect(vi.mocked(header.nativeChatToolRunHeader)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(duration.formatNativeChatDuration)).not.toHaveBeenCalled()
})

it('wakes only the duration leaf on clock ticks', () => {
  vi.useFakeTimers({ now: STARTED_AT })
  const view = renderRun([command('live', 'npm test', 'running')])
  // No zero clock: the label stands alone until the first second.
  expect(view.container.textContent).toBe('Running npm test')
  act(() => {
    vi.advanceTimersByTime(999)
  })
  expect(view.container.textContent).toBe('Running npm test')
  act(() => {
    vi.advanceTimersByTime(1)
  })
  expect(view.container.textContent).toBe('Running npm test · 1s')
  vi.clearAllMocks()
  for (let tick = 0; tick < 60; tick++) {
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
  }
  expect(view.container.textContent).toBe('Running npm test · 1m 1s')
  expect(vi.mocked(header.nativeChatToolRunHeader)).not.toHaveBeenCalled()
  expect(vi.mocked(liveStep.nativeChatLiveStepFacts)).not.toHaveBeenCalled()
  expect(formats()).toBe(0)
  expect(vi.mocked(runLabel.nativeChatToolRunSentence)).not.toHaveBeenCalled()
  expect(vi.mocked(duration.formatNativeChatDuration)).toHaveBeenCalledTimes(60)
})

it('names the running call once in an open run, and a tick wakes only its clock leaf', () => {
  vi.useFakeTimers({ now: STARTED_AT })
  const blocks = [
    command('done', 'ls', 'completed'),
    { type: 'tool-result', output: 'ok', callId: 'done' } satisfies NativeChatBlock,
    command('live', 'npm test', 'running')
  ]
  const view = renderRun(blocks, true)
  act(() => {
    vi.advanceTimersByTime(2_000)
  })
  const headerRow = view.container.querySelector('[data-native-chat-tool-run-state]')
  const text = view.container.textContent ?? ''
  // The header stays first with the run sentence; the running row carries the step and clock.
  expect(view.container.firstElementChild?.firstElementChild?.contains(headerRow)).toBe(true)
  expect(headerRow?.textContent).not.toContain('npm test')
  expect(text.match(/npm test/g)).toHaveLength(1)
  expect(text).toContain('Running npm test · 2s')
  vi.clearAllMocks()
  for (let tick = 0; tick < 60; tick++) {
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
  }
  expect(view.container.textContent).toContain('Running npm test · 1m 2s')
  expect(vi.mocked(header.nativeChatToolRunHeader)).not.toHaveBeenCalled()
  expect(vi.mocked(lineView.nativeChatToolLineView)).not.toHaveBeenCalled()
  expect(vi.mocked(liveStep.nativeChatLiveStepFacts)).not.toHaveBeenCalled()
  expect(formats()).toBe(0)
  expect(vi.mocked(duration.formatNativeChatDuration)).toHaveBeenCalledTimes(60)
  // Settling swaps the row's words in place.
  view.update([...blocks.slice(0, 2), command('live', 'npm test', 'completed')])
  expect(view.container.textContent).not.toContain('Running npm test')
})

/** Settled turns, then a live turn whose reply has streamed `text` so far. */
function replyTranscript(rows: number, text: string): NativeChatMessage[] {
  const messages = transcript(rows).slice(0, -1)
  messages.push(row('reply-live', 'assistant', [{ type: 'text', text }]))
  return messages
}

function renderSlots(rows: number) {
  const structure = replyTranscript(rows, 'Here')
  const turnKeys = structure.map((_, index) => `turn-${Math.floor(index / 2)}`)
  // The list keeps these across frames; only the rows change.
  const stable = {
    structureMessages: structure,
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
  const props = (messages: NativeChatMessage[]) => ({ ...stable, messages })
  let renders = 0
  const view = renderHook(
    (messages: NativeChatMessage[]) => {
      renders += 1
      return useNativeChatTranscriptSlots(props(messages))
    },
    {
      initialProps: structure
    }
  )
  // Streamed frames keep every earlier row and replace only the reply.
  const frame = (text: string) =>
    view.rerender([
      ...structure.slice(0, -1),
      row('reply-live', 'assistant', [{ type: 'text', text }])
    ])
  return { ...view, frame, renders: () => renders }
}

it('streams 100 reply frames with one render each, zero trailing-run derivations and one liveLine identity', () => {
  vi.useFakeTimers({ now: STARTED_AT })
  const counts = [300, 3_000, 30_000].map((rows) => {
    const view = renderSlots(rows)
    const mounted = view.renders()
    vi.clearAllMocks()
    const lines = new Set<unknown>()
    let text = 'Here'
    for (let frame = 0; frame < 100; frame++) {
      text += ` word${frame}`
      view.frame(text)
      act(() => {
        vi.advanceTimersByTime(100)
      })
      lines.add(view.result.current.liveLine)
    }
    const streamed = {
      derivations: vi.mocked(liveStep.nativeChatTrailingRunLive).mock.calls.length,
      headers: vi.mocked(header.nativeChatToolRunHeader).mock.calls.length,
      identities: lines.size,
      shown: view.result.current.liveLine !== null,
      // One render per frame: the hold timer sets no state while frames stream.
      frameRenders: view.renders() - mounted
    }
    // A reply still for 1.5 s (100 ms already passed) while the turn runs shows the bottom line once.
    act(() => {
      vi.advanceTimersByTime(1_300)
    })
    const before = view.result.current.liveLine
    act(() => {
      vi.advanceTimersByTime(100)
    })
    const after = view.result.current.liveLine
    view.unmount()
    return { ...streamed, heldUntilStill: before === null && after !== null }
  })
  expect(counts[0]).toEqual({
    derivations: 0,
    headers: 0,
    identities: 1,
    shown: false,
    frameRenders: 100,
    heldUntilStill: true
  })
  expect(counts[1]).toEqual(counts[0])
  expect(counts[2]).toEqual(counts[0])
  console.info(`streamed reply frames at 300/3k/30k rows: ${JSON.stringify(counts)}`)
})
