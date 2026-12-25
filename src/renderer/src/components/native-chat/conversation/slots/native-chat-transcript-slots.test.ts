import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatTurnDiffs } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import {
  buildNativeChatTranscript,
  buildNativeChatTranscriptSlots
} from './native-chat-transcript-slots'
import { parentQueueSendsNext } from './native-chat-transcript-input'
import { transcriptTailRow } from './native-chat-transcript-tail-row'
import { withStreamedRows } from './native-chat-transcript-streamed-slots'
import { DEFAULT_ROW_TYPOGRAPHY } from '../../viewport/virtualization/native-chat-row-height-estimate'

let clock = 0
const row = (
  id: string,
  role: NativeChatMessage['role'],
  blocks: NativeChatMessage['blocks']
): NativeChatMessage => ({ id, role, source: 'transcript', timestamp: (clock += 1), blocks })

const say = (id: string, role: NativeChatMessage['role'], text: string) =>
  row(id, role, [{ type: 'text', text }])
const run = (id: string, command: string) =>
  row(id, 'assistant', [
    { type: 'tool-call', name: 'Bash', input: { command }, callId: id, state: 'completed' }
  ])

// A bot's turn that only runs commands, waiting quietly between them.
const messages = [
  say('ask', 'user', 'Build and test the release.'),
  run('build', 'pnpm build &'),
  say('wait-1', 'assistant', '\n\nNO_REPLY'),
  run('test', 'pnpm test &'),
  say('wait-2', 'assistant', '\n\nNO_REPLY\n')
]

function slots({ botAnswers, working }: { botAnswers: boolean; working: boolean }) {
  return buildNativeChatTranscriptSlots({
    messages,
    turnKeys: messages.map(() => 'ask'),
    liveTurnKey: 'ask',
    receipts: new Map(),
    turnStatuses: {
      active: null,
      completedByTurn: working ? {} : { ask: { startedAt: 0, thinking: false, workedSeconds: 30 } }
    },
    turnDiffs: new Map(),
    // Unfolded, so the settled turn's rows all show.
    expandedTurnKeys: new Set(['ask']),
    isWorking: working,
    lifecycleWorking: false,
    botAnswers
  })
}

function drawn(options: { botAnswers: boolean; working: boolean }): string[][] {
  return slots(options).flatMap((slot) =>
    slot.kind === 'message' && slot.drawsMessage
      ? [(slot.workRun ?? [slot.message]).map((message) => message.id)]
      : []
  )
}

it("takes no row for a bot's marker-only answers while its turn works, so its calls stay one run", () => {
  expect(drawn({ botAnswers: true, working: true })).toEqual([['ask'], ['build', 'test']])
  // Elsewhere an agent's words draw as written.
  expect(drawn({ botAnswers: false, working: true })).toEqual([
    ['ask'],
    ['build'],
    ['wait-1'],
    ['test'],
    ['wait-2']
  ])
})

it("keeps the live run's frontier on its calls when the turn's last answer is marker-only", () => {
  const live = slots({ botAnswers: true, working: true }).find(
    (slot) => slot.kind === 'message' && slot.workRun !== undefined
  )
  expect(live?.kind === 'message' && live.trailingRun).toBe(true)
})

it('keeps only the settled turn\'s last marker-only answer, which reads "Nothing to report"', () => {
  expect(drawn({ botAnswers: true, working: false })).toEqual([
    ['ask'],
    ['build', 'test'],
    ['wait-2']
  ])
})

it("keeps the side chat's fork on the newest turn when its only reply is a hidden marker", () => {
  const rows = [
    say('hi', 'user', 'Hi.'),
    say('hello', 'assistant', 'Hello.'),
    say('post', 'user', 'Comment on the PR.'),
    run('comment', 'gh pr comment 7 --body done'),
    say('posted', 'assistant', 'NO_REPLY')
  ].map((message, index) => ({ ...message, journalPosition: { sequence: index + 1, index: 0 } }))
  const { slots, forkPoint } = buildNativeChatTranscript({
    messages: rows,
    turnKeys: ['hi', 'hi', 'post', 'post', 'post'],
    liveTurnKey: 'post',
    receipts: new Map(),
    turnStatuses: {
      active: null,
      completedByTurn: {
        hi: { startedAt: 0, thinking: false, workedSeconds: 2 },
        post: { startedAt: 0, thinking: false, workedSeconds: 5 }
      }
    },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false,
    botAnswers: true,
    forkOffer: {
      chat: {
        support: { kind: 'known', fork: 'checkpoint' },
        contextFloorSequence: 0,
        forkableItemIds: new Set(['hello', 'posted'])
      },
      latestTurnKey: 'post'
    }
  })
  expect(forkPoint).toEqual({ kind: 'ready', throughItemId: 'posted' })
  // The older reply is not drawn as the newest one.
  const hello = slots.find((slot) => slot.kind === 'message' && slot.message.id === 'hello')
  expect(hello?.kind === 'message' && hello.latestResponse).toBeFalsy()
})

it('folds the narration of a settled turn that acted and then answered only the marker, as before it hid', () => {
  const rows = [
    say('ask', 'user', 'Review the open PRs.'),
    say('plan', 'assistant', "I'll check the open PRs."),
    run('comment', 'gh pr comment 7 --body done'),
    say('posted', 'assistant', 'NO_REPLY')
  ]
  const shown = buildNativeChatTranscriptSlots({
    messages: rows,
    turnKeys: rows.map(() => 'ask'),
    liveTurnKey: 'ask',
    receipts: new Map(),
    turnStatuses: {
      active: null,
      completedByTurn: { ask: { startedAt: 0, thinking: false, workedSeconds: 5 } }
    },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false,
    botAnswers: true
  }).flatMap((slot) => (slot.kind === 'message' && slot.drawsMessage ? [slot.message.id] : []))
  expect(shown).toEqual(['ask'])
})

it('builds again when a streamed answer becomes, or stops being, only the marker', () => {
  const growing = (text: string) => [...messages.slice(0, 2), say('wait-1', 'assistant', text)]
  const build = (rows: NativeChatMessage[]) =>
    buildNativeChatTranscriptSlots({
      messages: rows,
      turnKeys: rows.map(() => 'ask'),
      liveTurnKey: 'ask',
      receipts: new Map(),
      turnStatuses: { active: null, completedByTurn: {} },
      turnDiffs: new Map(),
      expandedTurnKeys: new Set(),
      isWorking: true,
      lifecycleWorking: false,
      botAnswers: true
    })
  const partial = growing('NO_RE')
  const marker = growing('NO_REPLY')
  expect(withStreamedRows(build(partial), partial, marker)).toBeNull()
  expect(withStreamedRows(build(marker), marker, growing('NO_REPLY then more'))).toBeNull()
})

it('charges the unified in-flow action row to both latest and earlier replies', () => {
  const reply = say('reply', 'assistant', 'Done, six tests added.')
  const estimateOf = (rows: NativeChatMessage[], extra: { inSubagentSheet?: boolean } = {}) => {
    let turn = ''
    return buildNativeChatTranscriptSlots({
      inSubagentSheet: extra.inSubagentSheet,
      typography: DEFAULT_ROW_TYPOGRAPHY,
      messages: rows,
      turnKeys: rows.map((message) => (turn = message.role === 'user' ? message.id : turn)),
      liveTurnKey: undefined,
      receipts: new Map(),
      turnStatuses: { active: null, completedByTurn: {} },
      turnDiffs: new Map(),
      expandedTurnKeys: new Set(),
      isWorking: false,
      lifecycleWorking: false
    }).find((slot) => slot.kind === 'message' && slot.message.id === 'reply')!.estimatedHeight
  }
  const ask = say('ask', 'user', 'Add tests for the date helpers.')
  const later = [say('next', 'user', 'Thanks.'), say('next-reply', 'assistant', 'You are welcome.')]
  // The one-line reply's 24px minimum plus its 28px in-flow action row (mt-2 + h-5).
  expect(estimateOf([ask, reply])).toBe(24 + 28)
  expect(estimateOf([ask, reply, later[0]!])).toBe(24 + 28)
  expect(estimateOf([ask, reply, ...later])).toBe(24 + 28)
  // A subagent's sheet draws no action row, so its replies are not charged one.
  expect(estimateOf([ask, reply], { inSubagentSheet: true })).toBe(24)
})

const edit = (id: string) =>
  row(id, 'assistant', [
    { type: 'tool-call', name: 'Diff', input: { path: 'page.html' } },
    { type: 'tool-result', output: '@@ -1 +1 @@\n-old\n+new' }
  ])

function editedTurn() {
  const rows = [say('ask', 'user', 'Update the page.'), edit('change')]
  const turnKeys = ['ask', 'ask']
  return {
    messages: rows,
    turnKeys,
    liveTurnKey: 'ask',
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: nativeChatTurnDiffs(rows, turnKeys),
    expandedTurnKeys: new Set(['ask']),
    isWorking: true,
    lifecycleWorking: false,
    typography: DEFAULT_ROW_TYPOGRAPHY
  }
}

it('reserves no height for changed files while the reply streams', () => {
  const input = editedTurn()
  input.messages.push(say('reply', 'assistant', 'I updated'))
  input.turnKeys.push('ask')
  const live = buildNativeChatTranscriptSlots(input).at(-1)
  const withoutEdits = buildNativeChatTranscriptSlots({ ...input, turnDiffs: new Map() }).at(-1)
  expect(live).toMatchObject({
    activeTurnIsWorking: true,
    turnDiff: undefined,
    estimatedHeight: withoutEdits?.estimatedHeight
  })
  expect(buildNativeChatTranscriptSlots({ ...input, isWorking: false }).at(-1)).toMatchObject({
    turnDiff: { added: 1 }
  })
})

it('shows changed files on a tool-only tail when lifecycle work clears without a new row', () => {
  const input = { ...editedTurn(), isWorking: false }
  expect(buildNativeChatTranscriptSlots({ ...input, lifecycleWorking: true }).at(-1)).toMatchObject(
    { turnDiff: undefined }
  )
  expect(buildNativeChatTranscriptSlots(input).at(-1)).toMatchObject({
    message: { id: 'change' },
    turnDiff: { added: 1 }
  })
})

it('keeps the settled diff and its height while the queue starts the next send', () => {
  const input = editedTurn()
  const settled = buildNativeChatTranscriptSlots({ ...input, isWorking: false }).at(-1)
  const gap = { ...input, queueSendsNext: parentQueueSendsNext(null, true) }
  const { slots, forkPoint } = buildNativeChatTranscript({
    ...gap,
    forkOffer: {
      chat: {
        support: { kind: 'known', fork: 'checkpoint' },
        contextFloorSequence: 0,
        forkableItemIds: new Set(['change'])
      },
      latestTurnKey: 'ask'
    }
  })
  expect(slots.at(-1)).toMatchObject({
    turnDiff: { added: 1 },
    estimatedHeight: settled?.estimatedHeight,
    activeTurnIsWorking: true
  })
  expect(forkPoint).toEqual({ kind: 'reply-running' })
  expect(
    transcriptTailRow(gap.isWorking, null, {
      rows: gap.messages,
      liveTurnAnswered: true,
      liveTurnKey: gap.liveTurnKey,
      deliveryNotices: undefined,
      inSubagent: false,
      agent: 'codex'
    }).tailRow
  ).toBe('activity')
})

it('keeps a working subagent independent of the parent queue', () => {
  const sheet = buildNativeChatTranscriptSlots({
    ...editedTurn(),
    inSubagentSheet: true,
    queueSendsNext: parentQueueSendsNext('child', true)
  })
  expect(sheet.at(-1)).toMatchObject({ activeTurnIsWorking: true, turnDiff: undefined })
})

it('reveals the previous edits when the queued prompt takes ownership and keeps them during new edits', () => {
  const input = { ...editedTurn(), queueSendsNext: false }
  input.messages.push(say('next', 'user', 'Update it again.'))
  input.turnKeys.push('next')
  const summaries = () =>
    buildNativeChatTranscriptSlots(input).flatMap((slot) =>
      slot.kind === 'message' && slot.turnDiff ? [slot.message.id] : []
    )
  expect(summaries()).toEqual([])
  input.liveTurnKey = 'next'
  expect(summaries()).toEqual(['change'])
  input.messages.push(edit('another'))
  input.turnKeys.push('next')
  input.turnDiffs = nativeChatTurnDiffs(input.messages, input.turnKeys)
  expect(summaries()).toEqual(['change'])
})

it.each(['cancellation', 'interruption', 'failure'] as const)(
  'keeps recorded edits after %s',
  (verdict) => {
    const input = editedTurn()
    expect(buildNativeChatTranscriptSlots(input).at(-1)).toMatchObject({ turnDiff: undefined })
    const status = { startedAt: 0, thinking: false, workedSeconds: 2, verdict }
    const settled = buildNativeChatTranscriptSlots({
      ...input,
      isWorking: false,
      liveTurnKey: undefined,
      turnStatuses: { active: null, completedByTurn: { ask: status } }
    })
    expect(settled.at(-1)).toMatchObject({ turnDiff: { added: 1 } })
  }
)
