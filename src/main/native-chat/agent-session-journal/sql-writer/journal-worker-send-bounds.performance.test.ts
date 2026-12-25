// Large worker-send fix: `finishJournalSqlCommand` previously echoed full un-shortened multi-MB
// `tool-call` / `diff` payloads back to main in `commit.publication.items` (and `commit.value.items`
// + accidental `...result` spread of `result.value`), producing 16+ MB `committed` postMessage frames,
// while `ITEMS_BY_KIND_PAGE_JSON_BUDGET = 8 MiB` produced repeated 5.9 MB truncated reader replies.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  describeWorkerMessage,
  isLargeWorkerMessage
} from '../../../worker-threads/worker-message-shape'
import { runJournalTransaction } from '../database/journal-database'
import { openJournalDomainDatabase } from '../database/journal-domain-database'
import { applyJournalSqlStepCommand } from '../writing/journal-sql-step-command'
import { applyJournalSqlItemCommand } from '../items/journal-sql-item-command'
import {
  budgetItemsByKindPage,
  ITEMS_BY_KIND_PAGE_JSON_BUDGET
} from '../items/journal-items-by-kind-page'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'
import { JOURNAL_TOOL_OUTPUT_CAP_BYTES } from '../output/journal-tool-output-cap'

const cleanup: (() => void)[] = []

afterEach(() => {
  for (const step of cleanup.splice(0).toReversed()) {
    step()
  }
})

function openTestDomainDb() {
  const dir = mkdtempSync(join(tmpdir(), 'journal-worker-send-bounds-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const opened = openJournalDomainDatabase(join(dir, 'agent-session-domain.db'))
  cleanup.push(() => opened.db.close())
  return { dir, db: opened.db }
}

function hugeToolOutput(bytes: number): {
  kind: 'tool-call'
  name: string
  input: Record<string, unknown>
  state: 'completed'
  output: { head: string; byteLength: number; digest: string; truncated: boolean }
} {
  const head = 'x'.repeat(bytes)
  return {
    kind: 'tool-call',
    name: 'bash',
    input: { command: 'cat big.log' },
    state: 'completed',
    output: { head, byteLength: bytes, digest: 'sha256:test', truncated: false }
  }
}

describe('journal worker send size bounds performance contract', () => {
  it('bounds committed worker replies for multi-MB tool-call items and stores the capped output', () => {
    const { dir, db } = openTestDomainDb()
    const target = { sessionId: 'sess-large-commit', epoch: 'epoch-1', ownerToken: 'owner-1' }
    const largeBytes = 2 * 1024 * 1024
    const body = hugeToolOutput(largeBytes)

    db.prepare(
      `INSERT INTO journal_chat_state(workspace_id,session_id,epoch,last_sequence,highest_fence) VALUES('workspace',?,?,0,1)`
    ).run(target.sessionId, target.epoch)

    const itemCommit = runJournalTransaction(db, (writer) =>
      applyJournalSqlItemCommand(
        writer,
        dir,
        {
          target,
          operation: {
            kind: 'item',
            identity: { provider: 'claude', sessionId: target.sessionId, uuid: 'tool-1' },
            body,
            options: { fence: 1, turnScope: { kind: 'thread' } }
          }
        },
        1_000
      )
    )

    const itemMessage = { type: 'committed', id: 1, commit: itemCommit }
    const itemShape = describeWorkerMessage(itemMessage)
    expect(isLargeWorkerMessage(itemShape)).toBe(false)
    expect(itemShape.bytes).toBeLessThan(64 * 1024)
    expect(itemCommit.publication?.items[0]?.body.kind).toBe('tool-call')
    expect(itemCommit.publication?.items[0]?.body).toMatchObject({
      kind: 'tool-call',
      state: 'completed'
    })

    const stepCommit = runJournalTransaction(db, (writer) =>
      applyJournalSqlStepCommand(
        writer,
        dir,
        {
          target,
          operation: {
            kind: 'steps',
            steps: [
              {
                kind: 'item',
                identity: { provider: 'claude', sessionId: target.sessionId, uuid: 'tool-2' },
                body,
                reservedBytes: largeBytes + 64 * 1024,
                options: { fence: 1, turnScope: { kind: 'thread' } }
              }
            ]
          }
        },
        2_000
      )
    )

    const stepMessage = { type: 'committed', id: 2, commit: stepCommit }
    const stepShape = describeWorkerMessage(stepMessage)
    expect(isLargeWorkerMessage(stepShape)).toBe(false)
    expect(stepShape.bytes).toBeLessThan(64 * 1024)
    // Publication must not retain an internal `value` copy from `...result`.
    expect('value' in (stepCommit.publication ?? {})).toBe(false)

    // SQLite stores the capped copy, compressed or inline, still naming the whole output's size.
    const stored = db
      .prepare(
        'SELECT payload_json, output_blob FROM journal_items WHERE session_id = ? AND epoch = ? AND item_id = ?'
      )
      .get(target.sessionId, target.epoch, stepCommit.items[0]!.itemId)
    expect(stored).toBeDefined()
    const parsed = readJournalStoredItem(
      db,
      [target.sessionId, target.epoch],
      stored?.payload_json,
      stored?.output_blob
    )
    expect(stored?.output_blob).toBeInstanceOf(Uint8Array)
    expect(parsed.body.kind).toBe('tool-call')
    const output = parsed.body.kind === 'tool-call' ? parsed.body.output : undefined
    expect(Buffer.byteLength(output?.head ?? '')).toBeLessThanOrEqual(JOURNAL_TOOL_OUTPUT_CAP_BYTES)
    expect(output).toMatchObject({ byteLength: largeBytes, truncated: true })
  })

  it('keeps items-by-kind pages below the 4 MiB truncated worker-send threshold', () => {
    expect(ITEMS_BY_KIND_PAGE_JSON_BUDGET).toBe(2 * 2 ** 20)
    const rowPayload = JSON.stringify({
      itemId: 'item',
      ordinal: 1,
      revision: 1,
      sequence: 1,
      body: { kind: 'message', role: 'assistant', text: 'a'.repeat(512 * 1024) }
    })
    const rows = Array.from({ length: 12 }, (_, index) => ({
      ordinal: index + 1,
      payload_json: rowPayload
    }))

    const collected: AgentJournalRenderItem[] = []
    let cursor = 0
    let pages = 0
    while (cursor < rows.length) {
      const page = budgetItemsByKindPage(rows.slice(cursor), null)
      pages += 1
      const shape = describeWorkerMessage({ type: 'point', id: pages, result: page })
      expect(isLargeWorkerMessage(shape)).toBe(false)
      expect(shape.bytes).toBeLessThan(4 * 2 ** 20)
      collected.push(...page.items)
      if (page.nextOrdinal === null) {
        break
      }
      cursor = page.nextOrdinal
    }
    expect(collected).toHaveLength(rows.length)
    expect(pages).toBe(4)
  })
})
