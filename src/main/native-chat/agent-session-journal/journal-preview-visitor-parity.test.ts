import { afterEach, expect, it } from 'vitest'
import type Database from '../../sqlite/sync-database'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../shared/native-chat/native-chat-types'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionStopNoteIdentity } from '../../../shared/agent-session/view/structured-agent-session-stop-note-identity'
import { structuredAgentSessionCommandTurn } from '../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import { readCodexHistoryJournalView } from '../../codex/history/journal-views/codex-history-journal-view'
import { readPiHistoryJournalView } from '../../pi/rpc/history/rpc-history-journal-view'
import {
  claudeRootTurnsUpToTwo,
  newestClaudeRow
} from '../../claude/transcripts/claude-transcript-journal-rows'
import { structuredAgentSessionCommandWasStopped } from '../agent-session-wire/operations/structured-agent-session-command-turn'
import { savedRunningCodexRows } from '../../codex/structured/threads/codex-kept-turn-ordinals'
import type { JournalSqlReads } from './journal-sql-reads'
import {
  insertPreviewRow,
  previewHistoryJournal,
  previewJournalDatabase,
  previewJournalReads,
  wholeItemReads
} from './journal-preview-rows.test-support'

const THREAD = 'thread-1'
const HELPER = 'helper-thread'
const BIG = 'x'.repeat(150 * 1024)
const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

const key = (identity: AgentJournalItemIdentity) => agentJournalItemKey(identity)
const codexKey = (threadId: string, turnId: string, ordinal: number) =>
  key({ provider: 'codex', threadId, turnId, ordinal })
const orcaKey = (clientMessageId: string) => key({ provider: 'orca', clientMessageId })
const commandTurnItem = structuredAgentSessionCommandTurn('cmd-1').itemId

let sequence = 0
function row(
  db: Database.Database,
  itemId: string,
  body: AgentJournalItemBody,
  fields: Partial<AgentJournalRenderItem> = {},
  extension = ''
): void {
  sequence++
  const item: AgentJournalRenderItem = {
    itemId,
    revision: 1,
    sequence,
    sequenceIndex: sequence % 2,
    observedAt: sequence,
    turnScope: { kind: 'thread' },
    body,
    ...fields
  }
  // A newer host's row can carry fields this build does not know, so any kind can be large.
  const json = extension
    ? JSON.stringify(item).replace(
        `"body":{"kind":"${body.kind}"`,
        `"body":{"kind":"${body.kind}","${extension}":"${BIG}"`
      )
    : JSON.stringify(item)
  insertPreviewRow(db, item, json)
}

/** Every visitor's rows, each past the preview ceiling. */
function adversarialJournal(): Database.Database {
  const db = previewJournalDatabase()
  databases.push(db)
  sequence = 0
  const text: NativeChatBlock[] = [{ type: 'text', text: BIG }]
  row(db, orcaKey('send-1'), { kind: 'message', role: 'user', blocks: text })
  row(
    db,
    codexKey(THREAD, 'turn-a', 1),
    { kind: 'message', role: 'assistant', blocks: text },
    { turnScope: { kind: 'turn', turnItemId: orcaKey('turn:a') } }
  )
  row(
    db,
    orcaKey('turn:a'),
    {
      kind: 'turn',
      turnId: 'orca-turn-a',
      state: 'completed',
      providerTurnId: 'turn-a',
      userItemId: orcaKey('send-1')
    },
    {},
    'future'
  )
  row(
    db,
    orcaKey('turn:b'),
    { kind: 'turn', turnId: 'orca-turn-b', state: 'running', providerTurnId: 'turn-b' },
    {},
    'future'
  )
  row(
    db,
    orcaKey('codex-item:thread-1:item-1'),
    { kind: 'tool-call', name: 'shell', input: { command: BIG }, state: 'running' },
    { turnScope: { kind: 'turn', turnItemId: orcaKey('turn:b') } }
  )
  row(
    db,
    key({
      provider: 'legacy',
      agent: 'codex',
      sessionId: THREAD,
      recordId: 'turn-lifecycle:turn-c'
    }),
    { kind: 'status', text: BIG, turnLifecycle: { turnId: 'turn-c', state: 'completed' } }
  )
  row(db, orcaKey('cards'), {
    kind: 'message',
    role: 'assistant',
    blocks: [
      ...text,
      { type: 'subagent', id: HELPER, label: BIG, state: 'working', groupId: 'g' },
      {
        type: 'subagent',
        id: 'child-2',
        label: 'c',
        state: 'completed',
        groupId: 'g',
        parentId: HELPER
      }
    ]
  })
  row(
    db,
    codexKey(HELPER, 'h-turn-1', 1),
    { kind: 'message', role: 'assistant', blocks: text },
    { agentId: HELPER }
  )
  row(
    db,
    codexKey(HELPER, 'h-turn-1', 2),
    { kind: 'tool-call', name: 'shell', input: { command: BIG }, state: 'running' },
    { agentId: HELPER }
  )
  row(db, key({ provider: 'legacy', agent: 'pi', sessionId: 'pi-session', recordId: 'rec-1' }), {
    kind: 'message',
    role: 'assistant',
    blocks: text
  })
  for (const uuid of ['u1', 'u2']) {
    row(db, key({ provider: 'claude', sessionId: 'claude-session', uuid }), {
      kind: 'message',
      role: 'assistant',
      blocks: text
    })
  }
  row(
    db,
    key({ provider: 'claude', sessionId: 'claude-session', uuid: 'u3-child' }),
    { kind: 'message', role: 'assistant', blocks: text },
    { agentId: 'child-2' }
  )
  row(
    db,
    orcaKey('turn:child'),
    { kind: 'turn', turnId: 'child-turn', state: 'completed' },
    { agentId: 'child-2' },
    'future'
  )
  row(
    db,
    key(structuredAgentSessionStopNoteIdentity('stop-1')),
    { kind: 'status', text: BIG },
    { turnScope: { kind: 'turn', turnItemId: commandTurnItem } }
  )
  return db
}

async function visitorViews(reads: JournalSqlReads) {
  const journal = previewHistoryJournal(reads)
  const signal = new AbortController().signal
  return {
    codex: await readCodexHistoryJournalView(journal, THREAD, signal, false, true),
    codexHelper: await readCodexHistoryJournalView(journal, HELPER, signal, true),
    pi: await readPiHistoryJournalView(journal, new Set(['pi-session'])),
    claudeTurns: await claudeRootTurnsUpToTwo(reads, signal),
    claudeNewest: await newestClaudeRow(reads, 'claude-session', signal),
    commandStopped: await structuredAgentSessionCommandWasStopped({ reads }, 'compact:cmd-1')
  }
}

it('gives every preview visitor the same answer from previews as from whole items', async () => {
  const db = adversarialJournal()
  let shortened = 0
  const reads = previewJournalReads(db, (reply) => {
    if (reply.kind === 'items-by-kind') {
      shortened += reply.items.filter((item) => item.shortened).length
    }
  })
  const previews = await visitorViews(reads)
  expect(shortened).toBeGreaterThan(10)
  expect(await visitorViews(wholeItemReads(reads))).toEqual(previews)

  // Each visitor found what the rows hold, so equal answers are not empty ones.
  expect([...previews.codex.known].sort()).toEqual(['turn-a', 'turn-b', 'turn-c'])
  expect([...(previews.codex.terminal ?? [])].sort()).toEqual(['turn-a', 'turn-c'])
  expect([...(previews.codex.assistants ?? [])]).toEqual(['turn-a'])
  expect([...(previews.codex.openTools ?? [])]).toEqual(['turn-b'])
  expect(previews.codex.workingHelpers).toEqual(new Map([[HELPER, null]]))
  expect(previews.codex.settledHelpers).toEqual(new Set(['child-2']))
  expect([...previews.codexHelper.known]).toEqual(['h-turn-1'])
  expect([...previews.pi.accounted]).toEqual(['rec-1'])
  expect(previews.claudeTurns).toBe(2)
  expect(previews.claudeNewest).toBe('u2')
  expect(previews.commandStopped).toBe(true)
})

it('keeps a kept chat finding a running command by its whole input', async () => {
  const db = adversarialJournal()
  const saved = await savedRunningCodexRows(previewJournalReads(db), THREAD)
  expect(saved.commands).toEqual([[THREAD, 'item-1', orcaKey('codex-item:thread-1:item-1')]])
})
