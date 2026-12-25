import { expect, it } from 'vitest'
import { codexJournalItem } from './codex-structured-item-translation'
import { historySourceItem } from '../../history/journal-views/codex-history-item-values'
import { projectCodexHistoryItem } from '../../history/journal-views/codex-history-projection'
import { constrainSavedHistoryItem } from '../../history/journal-views/codex-history-saved-constraints'
import { retainedSize } from '../../history/journal-views/codex-history-workspace'
import { codexRolloutItem } from '../../history/rollouts/codex-rollout-item-projection'
import {
  capJournalToolOutput,
  isWholeOfCutOutput
} from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'
import { itemBlocks } from '../../../../shared/agent-session/view/structured-agent-session-item-blocks'
import { isNativeChatAskCall } from '../../../../shared/native-chat/input/questions/native-chat-ask-row'
import { nativeChatToolCategory } from '../../../../shared/native-chat/tools/native-chat-tool-icon'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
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

it('preserves original byteLength, digest, and truncated: true for newly imported >64 KiB dynamic tool results', () => {
  const whole = `${'line of report output\n'.repeat(60_000)}done`
  const raw: CodexThreadItem = {
    ...call,
    status: 'completed',
    contentItems: [{ type: 'inputText', text: whole }]
  }
  const expected = capJournalToolOutput(
    {
      itemId: 'call-1',
      revision: 1,
      sequence: 1,
      observedAt: 0,
      body: codexJournalItem(raw).body!
    },
    undefined
  )
  const projected = projectCodexHistoryItem(historySourceItem(raw)!, null)
  expect(projected).toEqual(expected.body)
  expect(projected?.kind === 'tool-call' && projected.output?.truncated).toBe(true)
  expect(
    projected?.kind === 'tool-call' &&
      projected.output !== undefined &&
      isWholeOfCutOutput(whole, projected.output)
  ).toBe(true)
  // Facts about the whole output never describe an output a later observation replaced.
  const replaced = projectCodexHistoryItem(
    { ...historySourceItem(raw)!, contentItems: [{ type: 'inputText', text: 'short' }] },
    null
  )
  expect(replaced?.kind === 'tool-call' && replaced.output).toMatchObject({
    head: 'short',
    byteLength: 5,
    truncated: false
  })
})

it('qualifies unqualified dynamicToolCall names so they cannot collide with ask or built-in tool categories', () => {
  const askBody = codexJournalItem({
    type: 'dynamicToolCall',
    id: 'call-ask',
    tool: 'ask_user_question',
    status: 'completed',
    arguments: { questions: [{ question: 'Pick one?' }] }
  }).body
  expect(askBody?.kind === 'tool-call' ? askBody.name : null).toBe('dynamic/ask_user_question')
  const askBlock = blocks(askBody)?.blocks[0]
  expect(askBlock && isNativeChatAskCall(askBlock)).toBe(false)

  const readBody = codexJournalItem({
    type: 'dynamicToolCall',
    id: 'call-read',
    tool: 'read',
    status: 'completed'
  }).body
  expect(readBody?.kind === 'tool-call' ? readBody.name : null).toBe('dynamic/read')
  expect(nativeChatToolCategory('dynamic/read')).toBeNull()
})

it('binds/borrows dynamicToolCall arguments, identity, durationMs, and non-truncated output in constrainSavedHistoryItem', () => {
  const bigArg = 'x'.repeat(20_000)
  const withCommandInput: CodexThreadItem = {
    ...call,
    arguments: { command: 'deploy', cwd: '/repo', prompt: 'go', payload: bigArg },
    status: 'completed',
    durationMs: 750,
    contentItems: [{ type: 'inputText', text: 'ok' }]
  }
  const saved: AgentJournalRenderItem = {
    itemId: 'call-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: codexJournalItem(withCommandInput).body!
  }
  const sparse = constrainSavedHistoryItem(saved, {
    type: 'dynamicToolCall',
    id: 'call-1',
    status: 'completed'
  })
  expect(sparse).not.toBeNull()
  expect(sparse?.namespace).toBe('demo')
  expect(sparse?.tool).toBe('get_status')
  expect(sparse?.durationMs).toBe(750)
  expect(sparse?.contentItems).toEqual([{ type: 'inputText', text: 'ok' }])
  expect(sparse?.arguments).toBe(saved.body.kind === 'tool-call' ? saved.body.input : undefined)
  expect(retainedSize(sparse, saved)).toBeLessThan(1024)

  // A row saved before names were qualified keeps matching its tool, even one named `dynamic`.
  for (const tool of ['get_status', 'dynamic']) {
    const bare: CodexThreadItem = {
      type: 'dynamicToolCall',
      id: 'call-1',
      tool,
      status: 'completed'
    }
    const body = codexJournalItem(bare).body
    const legacy = body?.kind === 'tool-call' ? { ...saved, body: { ...body, name: tool } } : null
    expect(constrainSavedHistoryItem(legacy, bare)?.tool).toBe(tool)
  }

  expect(
    constrainSavedHistoryItem(saved, {
      ...call,
      tool: 'different_tool',
      arguments: withCommandInput.arguments,
      status: 'completed'
    })
  ).toBeNull()
  expect(
    constrainSavedHistoryItem(saved, {
      ...call,
      arguments: { command: 'other' },
      status: 'completed'
    })
  ).toBeNull()
})
