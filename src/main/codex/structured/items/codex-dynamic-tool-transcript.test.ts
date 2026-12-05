import { expect, it } from 'vitest'
import { codexJournalItem } from './codex-structured-item-translation'
import { historySourceItem } from '../../history/journal-views/codex-history-item-values'
import { projectCodexHistoryItem } from '../../history/journal-views/codex-history-projection'
import { constrainSavedHistoryItem } from '../../history/journal-views/codex-history-saved-constraints'
import { retainedSize } from '../../history/journal-views/codex-history-workspace'
import { codexRolloutItem } from '../../history/rollouts/codex-rollout-item-projection'
import { capJournalToolOutput } from '../../../native-chat/agent-session-journal/journal-tool-output-cap'
import { itemBlocks } from '../../../../shared/agent-session/view/structured-agent-session-item-blocks'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { CodexThreadItem } from './codex-thread-item-identity'

const call = {
  type: 'dynamicToolCall',
  id: 'call-1',
  namespace: 'demo',
  tool: 'get_status',
  arguments: { project: 'sample' }
}
const finished = {
  ...call,
  status: 'failed',
  success: false,
  durationMs: 500,
  contentItems: [
    { type: 'inputText', text: 'Status service is unavailable.' },
    { type: 'inputImage', imageUrl: 'data:image/png;base64,AAAA' }
  ]
}

function blocks(body: AgentJournalItemBody | null) {
  return body && itemBlocks({ itemId: 'call-1', body, revision: 1, sequence: 1, observedAt: 1 })
}

it('renders live, App Server history and rollout dynamic tool calls as the same tool row', () => {
  expect(blocks(codexJournalItem({ ...call, status: 'inProgress' }).body)?.blocks).toEqual([
    expect.objectContaining({ type: 'tool-call', name: 'demo/get_status', state: 'running' })
  ])
  const live = codexJournalItem(finished)
  expect(live.handled).toBe(true)
  expect(blocks(live.body)?.blocks).toEqual([
    expect.objectContaining({
      type: 'tool-call',
      name: 'demo/get_status',
      callId: 'call-1',
      input: { project: 'sample' },
      state: 'failed',
      durationMs: 500
    }),
    {
      type: 'tool-result',
      callId: 'call-1',
      output: 'Status service is unavailable.\n[image]',
      isError: true
    }
  ])
  const source = historySourceItem(finished)
  expect(source && projectCodexHistoryItem(source)).toEqual(live.body)
  // Codex writes the core item to rollouts in its snake_case serde form.
  const rollout = codexRolloutItem({
    ...call,
    type: 'DynamicToolCall',
    status: 'failed',
    success: false,
    content_items: finished.contentItems,
    duration: { secs: 0, nanos: 500_000_000 }
  })
  expect(projectCodexHistoryItem(rollout!)).toEqual(live.body)
})

it('shows why a cancelled rollout call failed', () => {
  const rollout = codexRolloutItem({
    ...call,
    type: 'DynamicToolCall',
    status: 'failed',
    success: false,
    content_items: [],
    error: 'dynamic tool call was cancelled before receiving a response'
  })
  expect(blocks(projectCodexHistoryItem(rollout!))?.blocks.at(-1)).toEqual({
    type: 'tool-result',
    callId: 'call-1',
    output: 'dynamic tool call was cancelled before receiving a response',
    isError: true
  })
})

it('lets App Server history settle a dynamic tool row saved while it was running', () => {
  const saved = {
    itemId: 'call-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: codexJournalItem({ ...call, status: 'inProgress' }).body!
  }
  const source = historySourceItem(finished)!
  expect(constrainSavedHistoryItem(saved, source)).not.toBeNull()
  expect(projectCodexHistoryItem(source, saved)).toMatchObject({ state: 'failed' })
})

it('retains only the cut copy of an unsaved large dynamic tool result during catch-up', () => {
  const whole = `${'line of report output\n'.repeat(60_000)}done`
  const source = historySourceItem({
    ...call,
    status: 'completed',
    contentItems: [{ type: 'inputText', text: whole }]
  })!
  // Bounded ahead of the 16 MiB import workspace and catch-up plan budgets.
  expect(retainedSize(source, null)).toBeLessThan(68 * 1024)
  // The retained text is the saved cut copy byte for byte, so saved rows reconcile without churn.
  const saved = capJournalToolOutput(
    {
      itemId: 'call-1',
      revision: 1,
      sequence: 1,
      observedAt: 0,
      body: codexJournalItem({
        ...call,
        status: 'completed',
        contentItems: [{ type: 'inputText', text: whole }]
      }).body!
    },
    undefined
  )
  expect(source.contentItems).toEqual([
    { type: 'inputText', text: saved.body.kind === 'tool-call' ? saved.body.output!.head : '' }
  ])
})

it('holds the saved cut copy of a large dynamic tool result during catch-up', () => {
  const whole = `${'line of report output\n'.repeat(60_000)}done`
  const report = (text: string): CodexThreadItem => ({
    ...call,
    status: 'completed',
    contentItems: [{ type: 'inputText', text }]
  })
  const saved = capJournalToolOutput(
    {
      itemId: 'call-1',
      revision: 1,
      sequence: 1,
      observedAt: 0,
      body: codexJournalItem(report(whole)).body!
    },
    undefined
  )
  const head = saved.body.kind === 'tool-call' ? saved.body.output!.head : ''
  expect(saved.body.kind === 'tool-call' && saved.body.output?.truncated).toBe(true)
  const kept = constrainSavedHistoryItem(saved, historySourceItem(report(whole))!)
  expect(kept?.contentItems).toEqual([{ type: 'inputText', text: head }])
  expect(retainedSize(kept, saved)).toBeLessThan(4 * 1024)
})
