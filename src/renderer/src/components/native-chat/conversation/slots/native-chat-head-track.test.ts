import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { openNativeChatExpandedKeys } from '../../messages/disclosure/native-chat-expanded-keys'
import {
  NO_HEAD_TRACK,
  nativeChatHeadTrackStep,
  type NativeChatHeadTrack
} from './native-chat-head-track'
import { NO_TURNS } from './native-chat-held-open-turns'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'
import { buildNativeChatTranscript } from './native-chat-transcript-slots'

const text = (id: string, role: 'user' | 'assistant', words: string): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: null,
  blocks: [{ type: 'text', text: words }]
})

/** One row holding consecutive shell calls, as a read projects them. */
const calls = (id: string, from: number, to: number): NativeChatMessage => ({
  id,
  role: 'assistant',
  source: 'transcript',
  timestamp: null,
  blocks: Array.from({ length: to - from + 1 }, (_, offset): NativeChatMessage['blocks'] => [
    {
      type: 'tool-call',
      name: 'shell',
      callId: `c${from + offset}`,
      input: { command: `echo ${from + offset}` },
      state: 'completed'
    },
    { type: 'tool-result', callId: `c${from + offset}`, output: `out ${from + offset}` }
  ]).flat()
})

function input(
  messages: NativeChatMessage[],
  turnKeys: (string | undefined)[],
  settled: readonly string[],
  expandedTurnKeys: ReadonlySet<string>
): NativeChatTranscriptSlotsInput {
  return {
    messages,
    turnKeys,
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: {
      active: null,
      completedByTurn: Object.fromEntries(
        settled.map((key) => [key, { startedAt: 0, thinking: false, workedSeconds: 8 }])
      )
    },
    turnDiffs: new Map(),
    expandedTurnKeys,
    isWorking: false,
    lifecycleWorking: false
  }
}

/** One commit as the slots hook makes it: draw with the held turns, step the track, and step
 *  again until it settles, as a render-phase update re-renders. */
function commit(
  head: NativeChatHeadTrack,
  rows: NativeChatMessage[],
  pages: number,
  options: {
    turnKeys?: (string | undefined)[]
    settled?: readonly string[]
    expanded?: ReadonlySet<string>
    generation?: number
  } = {}
): NativeChatHeadTrack {
  const next = input(
    rows,
    options.turnKeys ?? rows.map(() => undefined),
    options.settled ?? [],
    options.expanded ?? NO_TURNS
  )
  let current = head
  for (let pass = 0; pass < 4; pass += 1) {
    const drawn = {
      ...next,
      expandedTurnKeys: openNativeChatExpandedKeys(next.expandedTurnKeys, current.held)
    }
    const stepped = nativeChatHeadTrackStep(current, {
      transcript: 'claude:s',
      generation: options.generation ?? 0,
      pages,
      input: { ...drawn, expandedTurnKeys: next.expandedTurnKeys },
      structure: next.messages,
      slots: buildNativeChatTranscript(drawn).slots
    })
    if (stepped === current) {
      return current
    }
    current = stepped
  }
  throw new Error('The head track did not settle')
}

const prompt = text('prompt', 'user', 'Do it')
const answer = text('answer', 'assistant', 'Done.')
const run = calls('run', 0, 7)
const thought: NativeChatMessage = { ...text('thought', 'assistant', 'Hmm.'), role: 'reasoning' }

it('holds open the turn an applied page settles while its work is drawn, until the reader has it', () => {
  // The first window starts at the run's head, inside a turn that has not yet seen its prompt.
  const head = commit(NO_HEAD_TRACK, [run, answer], 0)
  const rows = [prompt, run, answer]
  const turnKeys = ['p', 'p', 'p']
  const paged = commit(head, rows, 1, { turnKeys, settled: ['p'] })
  expect([...paged.held]).toEqual(['p'])
  // The reader's expanded turns take the held turn over; their status row folds it as usual.
  const opened = commit(paged, rows, 1, { turnKeys, settled: ['p'], expanded: new Set(['p']) })
  expect(opened.held.size).toBe(0)
  // A trim or reset starts over.
  expect(commit(paged, rows, 1, { turnKeys, settled: ['p'], generation: 1 }).held.size).toBe(0)
})

it('holds nothing for a change that is not an applied page continuing the window by row id', () => {
  let head = commit(NO_HEAD_TRACK, [thought, run, answer], 0)
  // A reorder while a page is in flight, then that page completing empty.
  const reordered = [run, thought, answer]
  head = commit(head, reordered, 0)
  head = commit(head, reordered, 1)
  // A reorder in the same commit as a page's count moving is not that page continuing the window.
  head = commit(head, [thought, run, answer], 2)
  expect(head.held.size).toBe(0)
  // Older rows arriving with no applied page (a first load in steps) hold nothing.
  const stepped = [prompt, run, thought, answer]
  head = commit(head, stepped, 2, { turnKeys: ['p', 'p', 'p', 'p'], settled: ['p'] })
  expect(head.held.size).toBe(0)
  expect(head.window?.messages).toBe(stepped)
  // A page that merges the window's first row into an earlier row (its earlier calls) keeps no
  // row id the reader saw, so it folds as it always has.
  const window = commit(NO_HEAD_TRACK, [calls('late', 6, 7), answer], 0)
  const merged = [prompt, calls('early', 0, 7), answer]
  expect(commit(window, merged, 1, { turnKeys: ['p', 'p', 'p'], settled: ['p'] }).held.size).toBe(0)
})

it('compares a page with the latest window, after appends and turn-only changes', () => {
  let head = commit(NO_HEAD_TRACK, [run], 0)
  const appended = [run, answer]
  head = commit(head, appended, 0)
  expect(head.window?.messages).toBe(appended)
  const turns = ['q', 'q']
  head = commit(head, appended, 0, { turnKeys: turns })
  expect(head.window?.turnKeys).toBe(turns)
  head = commit(head, [prompt, run, answer], 1, { turnKeys: ['p', 'p', 'p'], settled: ['p'] })
  expect([...head.held]).toEqual(['p'])
})

it('leaves a turn the reader folded folded when an older page lands', () => {
  const turn = [text('q', 'user', 'Look'), calls('x', 0, 0), text('qa', 'assistant', 'Seen.')]
  const turnKeys = ['q', 'q', 'q']
  // The reader had the turn open when the window was recorded, then folded it again.
  let head = commit(NO_HEAD_TRACK, turn, 0, { turnKeys, settled: ['q'], expanded: new Set(['q']) })
  head = commit(head, turn, 0, { turnKeys, settled: ['q'] })
  const paged = [text('z', 'user', 'Before'), text('za', 'assistant', 'Earlier.'), ...turn]
  head = commit(head, paged, 1, { turnKeys: ['z', 'z', ...turnKeys], settled: ['z', 'q'] })
  expect(head.held.size).toBe(0)
})
