import { afterEach, describe, expect, it } from 'vitest'
import type Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readJournalSessionSpend } from './journal-sql-session-spend'
import {
  PREVIEW_PREFIX,
  insertPreviewRow,
  previewJournalDatabase
} from './journal-preview-rows.test-support'

const databases: Database.Database[] = []

afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function makeTurnRow(
  sequence: number,
  turnId: string,
  state: 'running' | 'completed' | 'interrupted',
  contextUsage: Extract<AgentJournalRenderItem['body'], { kind: 'turn' }>['contextUsage'],
  options?: { agentId?: string; parentAgentId?: string }
): AgentJournalRenderItem {
  return {
    itemId: `turn:${turnId}`,
    revision: 1,
    sequence,
    observedAt: sequence * 1000,
    ...(options?.agentId ? { agentId: options.agentId } : {}),
    ...(options?.parentAgentId ? { parentAgentId: options.parentAgentId } : {}),
    body: {
      kind: 'turn',
      turnId,
      state,
      ...(contextUsage ? { contextUsage } : {})
    }
  }
}

function insertTurnMarker(
  db: Database.Database,
  sequence: number,
  turnId: string,
  state: 'running' | 'completed' | 'interrupted',
  contextUsage: Extract<AgentJournalRenderItem['body'], { kind: 'turn' }>['contextUsage'],
  options?: { agentId?: string; parentAgentId?: string; root?: number }
): void {
  const row = makeTurnRow(sequence, turnId, state, contextUsage, options)
  insertPreviewRow(db, row)
  db.prepare(
    `UPDATE journal_items SET turn_marker=1, root=? WHERE session_id=? AND epoch=? AND item_id=?`
  ).run(
    options?.root ?? (options?.agentId || options?.parentAgentId ? 0 : 1),
    ...PREVIEW_PREFIX,
    row.itemId
  )
}

describe('readJournalSessionSpend', () => {
  it('sums settled root turns across the epoch, excludes running/subagent turns, and survives /context reports', () => {
    const db = previewJournalDatabase()
    databases.push(db)

    // Older settled root turn whose `used` was overwritten by a `/context` report but retained `turnSpend`.
    insertTurnMarker(db, 10, 't1', 'completed', {
      used: {
        kind: 'report',
        model: 'claude-sonnet-4',
        usedTokens: 42_000,
        windowTokens: 200_000,
        percentage: 21,
        categories: [],
        capturedAt: 10_500
      },
      turnSpend: {
        inputTokens: 1_000,
        cacheCreationInputTokens: 200,
        cacheReadInputTokens: 300,
        outputTokens: 100
      }
    })

    // Subagent turn must never inflate main-thread cumulative spend.
    insertTurnMarker(
      db,
      20,
      'sub-t1',
      'completed',
      {
        turnSpend: {
          inputTokens: 9_000,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          outputTokens: 900
        }
      },
      { agentId: 'subagent-1', parentAgentId: 'root' }
    )

    // Legacy settled root turn written before `turnSpend` existed (uses billable estimate fallback).
    insertTurnMarker(db, 30, 't2', 'completed', {
      used: {
        kind: 'estimate',
        capturedAt: 30_500,
        usage: {
          inputTokens: 500,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 1_500,
          outputTokens: 250
        }
      }
    })

    // Running root turn must not enter the settled baseline yet.
    insertTurnMarker(db, 40, 't3', 'running', {
      turnSpend: {
        inputTokens: 400,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        outputTokens: 50
      }
    })

    expect(readJournalSessionSpend(db, PREVIEW_PREFIX)).toEqual({
      settled: {
        totalTokens: 3_850,
        inputTokens: 1_500,
        outputTokens: 350,
        cacheReadInputTokens: 1_800,
        cacheCreationInputTokens: 200,
        turnsCounted: 2
      },
      settledThroughSequence: 30
    })
  })
})
