import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalHistoryItem } from '../../native-chat/agent-session-journal/journal-history-items'
import { claudeCompactionIdentity } from '../structured/journal/claude-journal-compactions'
import { createClaudeTranscriptImportPlan } from './claude-transcript-import-plan'
import {
  claudeRestoredItemBody,
  createClaudeTranscriptItemReader
} from './claude-transcript-item-reader'
import { parseJournalHistoryMutations } from '../../native-chat/agent-session-journal/writing/journal-writer-step'

const SESSION = 'orca-chat'
const PROVIDER = '2abbdce5-4589-40ed-b849-0cec8fcfda83'
const at = (second: number) => `2026-11-25T10:00:${String(second).padStart(2, '0')}.000Z`

const prompt = (uuid: string, parentUuid: string | null, second: number) => ({
  type: 'user',
  uuid,
  parentUuid,
  sessionId: PROVIDER,
  timestamp: at(second),
  message: { role: 'user', content: `Synthetic turn ${uuid}` }
})
const boundary = (uuid: string, logicalParentUuid: string, second: number) => ({
  type: 'system',
  subtype: 'compact_boundary',
  uuid,
  parentUuid: null,
  logicalParentUuid,
  sessionId: PROVIDER,
  timestamp: at(second),
  compactMetadata: { trigger: 'auto', preTokens: 39559 }
})

const promptKey = (uuid: string) =>
  agentJournalItemKey({ provider: 'claude', sessionId: PROVIDER, uuid })
const savedRow = (key: string, body: AgentJournalItemBody): JournalHistoryItem => ({
  key,
  canonicalItemId: key,
  removed: false,
  item: { itemId: key, revision: 1, body, sequence: 1, observedAt: 1 }
})

async function catchUp(rows: Record<string, unknown>[], saved: JournalHistoryItem[]) {
  const byKey = new Map(saved.map((entry) => [entry.key, entry]))
  const items = await createClaudeTranscriptItemReader(
    {
      historyItems: async (keys) => keys.flatMap((key) => byKey.get(key) ?? []),
      claudeHistoryPrompts: async () => []
    },
    SESSION,
    [],
    []
  )
  const plan = createClaudeTranscriptImportPlan({
    sessionId: SESSION,
    providerSessionId: PROVIDER,
    epoch: 'epoch',
    items,
    rewound: false,
    check: () => {}
  })
  for (const row of rows) {
    await items.loadRow(row, PROVIDER)
    await plan.restore(row)
  }
  const result = await plan.finish()
  plan.dispose()
  const mutations =
    result?.flatMap((entry) => parseJournalHistoryMutations(entry.serializedMutations)) ?? []
  return {
    compactions: mutations.filter(
      (row) =>
        row.kind === 'item' && row.body.kind === 'status' && row.body.presentation === 'compaction'
    ),
    keys: mutations.map((row) => agentJournalItemKey(row.identity))
  }
}

// The live writer keys the row by the stream frame; catch-up must land on that same row.
const liveKey = agentJournalItemKey(
  claudeCompactionIdentity({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'b1',
    session_id: PROVIDER,
    parent_tool_use_id: null
  })!
)

// Claude Code 2.1.332 manual /compact, captured 2026-11-25: the boundary precedes the command row.
const manualCompact = (parent: string) => [
  {
    ...boundary('b1', parent, 4),
    compactMetadata: { trigger: 'manual', preTokens: 38625 }
  },
  {
    type: 'user',
    uuid: 's1',
    parentUuid: 'b1',
    sessionId: PROVIDER,
    timestamp: at(4),
    isCompactSummary: true,
    isVisibleInTranscriptOnly: true,
    message: {
      role: 'user',
      content: 'This session is being continued from a previous conversation.'
    }
  },
  {
    type: 'user',
    uuid: 'c1',
    parentUuid: 's1',
    sessionId: PROVIDER,
    timestamp: at(3),
    message: {
      role: 'user',
      content:
        '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>'
    }
  },
  {
    type: 'user',
    uuid: 'o1',
    parentUuid: 'c1',
    sessionId: PROVIDER,
    timestamp: at(5),
    message: { role: 'user', content: '<local-command-stdout>Compacted</local-command-stdout>' }
  }
]

describe('Claude compaction rows on transcript catch-up', () => {
  it('restores only the summary linked to its own boundary, keeping one row', async () => {
    const restored = await catchUp(
      [
        prompt('u1', null, 1),
        boundary('b1', 'u1', 2),
        { ...prompt('s1', 'b1', 3), isCompactSummary: true },
        boundary('b1', 'u1', 2),
        boundary('b2', 's1', 4),
        { ...prompt('s2', 'unrelated', 5), isCompactSummary: true }
      ],
      []
    )
    expect(
      restored.compactions.map(
        (row) => row.kind === 'item' && row.body.kind === 'status' && row.body.compaction
      )
    ).toEqual([
      {
        tokensBefore: 39559,
        summary: 'Synthetic turn s1',
        evidence: { provider: 'Claude', trigger: 'auto', measurement: 'boundary' }
      },
      {
        tokensBefore: 39559,
        evidence: { provider: 'Claude', trigger: 'auto', measurement: 'boundary' }
      }
    ])
  })

  it('recovers an automatic boundary from unseen work under the live key', async () => {
    const unseen = await catchUp([prompt('u1', null, 1), boundary('b1', 'u1', 2)], [])
    expect(unseen.compactions.map((row) => agentJournalItemKey(row.identity))).toEqual([liveKey])
  })

  it('leaves boundaries Orca already showed, or could have, to the live writer', async () => {
    // Older builds saved /compact under the command's own key and no automatic row at all.
    const savedTurn = await catchUp(
      [prompt('u1', null, 1), boundary('b1', 'u1', 2)],
      [
        savedRow(promptKey('u1'), {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Synthetic turn u1' }]
        })
      ]
    )
    expect(savedTurn.compactions).toEqual([])

    // A recovered divider would otherwise land below the later reply already on screen.
    const beforeSaved = await catchUp(
      [prompt('u1', null, 1), boundary('b1', 'u1', 2), prompt('u2', 'b1', 3)],
      [
        savedRow(promptKey('u2'), {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Synthetic turn u2' }]
        })
      ]
    )
    expect(beforeSaved.keys).not.toContain(liveKey)

    // Orca's /compact wrote its own row live, which catch-up cannot see before the command row.
    const manual = await catchUp([prompt('u1', null, 1), ...manualCompact('u1')], [])
    expect(manual.compactions).toEqual([])
  })

  it("adds nothing for Orca's own /compact, including what its hooks printed", async () => {
    const userRow = (text: string): AgentJournalItemBody => ({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text }]
    })
    // A PostCompact hook's output lands in the command's stdout row.
    const rows = manualCompact('u1').map((row) =>
      row.uuid === 'o1'
        ? {
            ...row,
            message: {
              role: 'user',
              content: '<local-command-stdout>Compacted PostCompact hook ran</local-command-stdout>'
            }
          }
        : row
    )
    const resumed = await catchUp(
      [prompt('u1', null, 1), ...rows],
      [
        savedRow(promptKey('u1'), userRow('Synthetic turn u1')),
        savedRow(promptKey('c1'), userRow('/compact'))
      ]
    )
    expect(resumed.keys).toEqual([])
  })
})

describe('a saved compaction row on catch-up', () => {
  // The live stream reported the size after; Claude saved only the size before.
  it('keeps the sizes live delivery recorded', () => {
    const live: AgentJournalItemBody = {
      kind: 'status',
      text: 'Context compacted',
      presentation: 'compaction',
      compaction: { tokensBefore: 39559, tokensAfter: 10108 }
    }
    const transcript: AgentJournalItemBody = {
      kind: 'status',
      text: 'Context compacted',
      presentation: 'compaction',
      compaction: { tokensBefore: 39559 }
    }
    expect(claudeRestoredItemBody(transcript, live)).toEqual(live)
  })
})
