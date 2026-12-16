// @vitest-environment happy-dom
// Perf contract (#71605) for the live step line: the step comes from the trailing run's own header, formats
// only when its facts change, and a clock tick wakes only the duration leaf.
import { act, cleanup, render } from '@testing-library/react'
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
import { buildNativeChatTranscript } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatToolRun } from './NativeChatToolRun'

vi.mock('../../../../../../shared/native-chat/tools/native-chat-tool-run-header', { spy: true })
vi.mock('../../../../../../shared/native-chat/tools/native-chat-tool-activity', { spy: true })
vi.mock('../../../../../../shared/native-chat/tools/native-chat-live-step', { spy: true })
vi.mock('../../../../../../shared/native-chat/transcript/turns/native-chat-duration', { spy: true })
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

function renderRun(blocks: NativeChatBlock[]) {
  const props = (next: NativeChatBlock[]) => ({
    blocks: next,
    expandSignal: false,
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
    expect(built.trailingRunHasStep).toBe(true)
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
  expect(view.container.textContent).toBe('Running npm test · 0s')
  vi.clearAllMocks()
  for (let tick = 0; tick < 60; tick++) {
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
  }
  expect(view.container.textContent).toBe('Running npm test · 1m 0s')
  expect(vi.mocked(header.nativeChatToolRunHeader)).not.toHaveBeenCalled()
  expect(vi.mocked(liveStep.nativeChatLiveStepFacts)).not.toHaveBeenCalled()
  expect(formats()).toBe(0)
  expect(vi.mocked(runLabel.nativeChatToolRunSentence)).not.toHaveBeenCalled()
  expect(vi.mocked(duration.formatNativeChatDuration)).toHaveBeenCalledTimes(60)
})
