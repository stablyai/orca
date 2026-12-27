import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { projectStructuredItemsToNativeChat } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { selectStructuredAgentTurnBars } from '../../../../shared/agent-session/view/structured-agent-session-turn-timing'
import {
  nativeChatTurnFold,
  nativeChatTurnFoldRow
} from '../../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import { nativeChatRowsInDrawOrder } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-grouping'
import { nativeChatTurnMembership } from '../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { prepareLegacyTranscriptImport } from '../../../native-chat/agent-session-journal/history-import/journal-legacy-import'
import { historySourceItem } from '../../history/journal-views/codex-history-item-values'
import { chat, STARTED_AT, turn } from '../threads/codex-thread-catch-up-contract-test-fixture'

const THREAD = '01a17c81-30d1-72f0-b84e-002ddfe6fd47'
const envelope = (input: string) =>
  `<codex_delegation>\n  <source_thread_id>5b67ecb0-de30-40f2-9cbf-88512268266e</source_thread_id>\n  <input>${input}</input>\n</codex_delegation>`
const delegation = (index: number) => ({
  type: 'functionCallOutput',
  id: `d-${index}`,
  namespace: index === 1 ? 'codex_tui' : 'codex_app',
  name: index === 1 ? 'create_thread' : 'send_message_to_thread',
  output: envelope(`task ${index} &lt;a&gt;\n&amp;lt;`)
})
const reply = (index: number) => ({
  type: 'agentMessage',
  id: `a-${index}`,
  text: `answer ${index}`
})
const delegatedTurn = (index: number) => ({
  ...turn(index),
  items: [delegation(index), reply(index)]
})
const task = (index: number) => `system:task ${index} <a>\n&lt;`

/** The rows a chat still draws once its settled turns fold. */
function drawn(items: readonly AgentJournalRenderItem[]): string[] {
  const projected = projectStructuredItemsToNativeChat(items)
  const membership = nativeChatTurnMembership(projected, { items, submissions: [] })
  const messages = nativeChatRowsInDrawOrder(projected, membership.drawOrder)
  const turnKeys = nativeChatRowsInDrawOrder(membership.turnKeys, membership.drawOrder)
  const { settledTurns } = selectStructuredAgentTurnBars(items, [], null)
  const { foldedRows } = nativeChatTurnFold({
    rows: messages.map((message, index) =>
      nativeChatTurnFoldRow(message, turnKeys[index], undefined)
    ),
    settledTurnKeys: new Set([...settledTurns].flatMap(([key, settled]) => (settled ? [key] : []))),
    expandedTurnKeys: new Set()
  })
  return messages.flatMap(({ role, blocks }, index) =>
    foldedRows.has(index)
      ? []
      : blocks.map((block) => `${role}:${block.type === 'text' ? block.text : block.type}`)
  )
}

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps every reply and delegated prompt drawn after a Codex history catch-up', async () => {
  const c = await chat({ now: STARTED_AT * 1000 })
  const turns = [turn(0), delegatedTurn(1), delegatedTurn(2)]
  const expected = [
    'user:ask 0',
    'assistant:answer 0',
    task(1),
    'assistant:answer 1',
    task(2),
    'assistant:answer 2'
  ]
  await c.open(turns)
  expect(drawn(await readTestJournalItems(c.journal))).toEqual(expected)
  await c.reopen()
  await c.open([...turns, delegatedTurn(3)])
  expect(drawn(await readTestJournalItems(c.journal))).toEqual([
    ...expected,
    'system:Continued outside this chat.',
    task(3),
    'assistant:answer 3'
  ])
})

it('keeps the reply before a prompt delegated into a running turn', async () => {
  const c = await chat({ now: STARTED_AT * 1000 })
  const ask = { type: 'userMessage', id: 'u-0', content: [{ type: 'text', text: 'ask 0' }] }
  await c.open([{ ...turn(0), items: [ask, reply(0), delegation(5), reply(5)] }])
  expect(drawn(await readTestJournalItems(c.journal))).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    task(5),
    'assistant:answer 5'
  ])
})

it('leaves turns saved without their delegated prompt as they were', async () => {
  const c = await chat({ now: STARTED_AT * 1000 })
  await c.open([turn(0), { ...turn(1), items: [reply(1)] }])
  const before = await readTestJournalItems(c.journal)
  await c.reopen()
  await c.open([turn(0), delegatedTurn(1), delegatedTurn(2)])
  const after = await readTestJournalItems(c.journal)
  expect(after.slice(0, before.length)).toEqual(before)
  expect(drawn(after)).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    'assistant:answer 1',
    'system:Continued outside this chat.',
    task(2),
    'assistant:answer 2'
  ])
})

it('keeps every reply and delegated prompt drawn after a rollout import', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-codex-delegation-'))
  directories.push(root)
  const filePath = join(root, `rollout-2026-10-27T00-00-00-${THREAD}.jsonl`)
  const records = [0, 1, 2].flatMap((index) => {
    const event = (type: string, seconds: number, payload: Record<string, unknown>) => ({
      type: 'event_msg',
      timestamp: new Date((STARTED_AT + index * 100 + seconds) * 1000).toISOString(),
      payload: { type, thread_id: THREAD, turn_id: `turn-${index}`, ...payload }
    })
    const opening =
      index === 0
        ? { type: 'UserMessage', id: 'u-0', content: [{ type: 'text', text: 'ask 0' }] }
        : { ...delegation(index), type: 'FunctionCallOutput' }
    const answer = {
      type: 'AgentMessage',
      id: `a-${index}`,
      content: [{ type: 'Text', text: `answer ${index}` }]
    }
    return [
      event('task_started', 0, { started_at: STARTED_AT + index * 100 }),
      event('item_completed', 1, { item: opening }),
      event('item_completed', 2, { item: answer }),
      event('task_complete', 50, { completed_at: STARTED_AT + index * 100 + 50 })
    ]
  })
  const meta = { type: 'session_meta', payload: { id: THREAD, history_mode: 'paginated' } }
  await writeFile(
    filePath,
    [meta, ...records]
      .map((record, ordinal) => `${JSON.stringify({ ...record, ordinal })}\n`)
      .join('')
  )
  const result = await prepareLegacyTranscriptImport({
    agent: 'codex',
    sessionId: THREAD,
    options: {
      filePath,
      codexSessionsDirs: [root],
      source: { providerSessionId: THREAD, workspaceCwd: '/workspace' }
    }
  })
  assert(result.ok)
  const items = result.items.map(({ identity, body, turnScope }, index) => ({
    itemId: agentJournalItemKey(identity),
    body,
    turnScope,
    revision: 1,
    sequence: index + 1,
    observedAt: 0
  }))
  expect(drawn(items)).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    task(1),
    'assistant:answer 1',
    task(2),
    'assistant:answer 2'
  ])
})

it('does not turn unrelated or malformed function results into delegations', () => {
  const item = delegation(1)
  expect(historySourceItem(item)).not.toBeNull()
  expect(historySourceItem({ ...item, namespace: 'other' })).toBeNull()
  expect(historySourceItem({ ...item, name: 'read_thread' })).toBeNull()
  expect(historySourceItem({ ...item, output: item.output.replace('</input>', '') })).toBeNull()
})
