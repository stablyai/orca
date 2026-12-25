import { unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LEGACY_IMPORT_BLOCK_LIMITS } from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import { boundInlineText } from '../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import {
  cleanupAntigravityReconcileHarnesses,
  setupAntigravityReconcileHarness as setupHarness,
  TEST_NOW as NOW,
  TEST_PROVIDER_SESSION_ID as PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

const at = (seconds: number) => new Date(NOW + seconds * 1000).toISOString()
const agyUserLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: at(seconds),
    content: `<USER_REQUEST>${text}</USER_REQUEST>`
  })
const agyReplyLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: at(seconds),
    model: 'gemini-4-neon-high',
    content: text
  })

afterEach(cleanupAntigravityReconcileHarnesses)

async function seedPreUpgradeTruncatedImportedTurns(
  harness: Awaited<ReturnType<typeof setupHarness>>,
  longReply: string
) {
  const truncatedReply = boundInlineText(longReply, LEGACY_IMPORT_BLOCK_LIMITS).text
  expect(truncatedReply).toContain('[Orca: output truncated —')

  const live = await harness.openForWrite()
  await live.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: 1,
    items: [
      {
        identity: {
          provider: 'legacy',
          agent: 'antigravity',
          sessionId: PROVIDER_SESSION_ID,
          recordId: '0'
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'First prompt' }] },
        ownerFence: 0,
        observedAt: NOW + 1000
      },
      {
        identity: {
          provider: 'legacy',
          agent: 'antigravity',
          sessionId: PROVIDER_SESSION_ID,
          recordId: '1'
        },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'First reply' }]
        },
        ownerFence: 0,
        observedAt: NOW + 2000
      },
      {
        identity: {
          provider: 'legacy',
          agent: 'antigravity',
          sessionId: PROVIDER_SESSION_ID,
          recordId: '2'
        },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Second prompt' }] },
        ownerFence: 0,
        observedAt: NOW + 3000
      },
      {
        identity: {
          provider: 'legacy',
          agent: 'antigravity',
          sessionId: PROVIDER_SESSION_ID,
          recordId: '3'
        },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: truncatedReply }]
        },
        ownerFence: 0,
        observedAt: NOW + 4000
      }
    ]
  })
  const cursorBefore = live.cursor()
  await live.close()
  return { cursorBefore, truncatedReply }
}

describe('Antigravity at-rest reconciliation against pre-upgrade truncated assistant rows', () => {
  it('matches a pre-upgrade >16 KiB truncated imported turn on full transcript without rewriting or inserting a divider', async () => {
    const harness = await setupHarness('session-upgrade-full-bounded-match')
    const longReply = `${'Detailed explanation. '.repeat(1200)}[citation: end]`
    const { cursorBefore } = await seedPreUpgradeTruncatedImportedTurns(harness, longReply)

    await harness.writeTranscript(
      [
        agyUserLine(0, 'First prompt', 1),
        agyReplyLine(1, 'First reply', 2),
        agyUserLine(2, 'Second prompt', 3),
        agyReplyLine(3, longReply, 4)
      ],
      10
    )

    const opened = await harness.openAtRest()
    expect(opened.journal.cursor()).toEqual(cursorBefore)
    const items = await harness.readItems(opened.journal)
    expect(items.some((item) => item.body.kind === 'status')).toBe(false)
    expect(items).toHaveLength(4)
  })

  it('appends new external turns on compact transcript without hitting compact-transcript-cannot-delete', async () => {
    const harness = await setupHarness('session-upgrade-compact-bounded-match')
    const longReply = `${'Detailed explanation. '.repeat(1200)}[citation: end]`
    await seedPreUpgradeTruncatedImportedTurns(harness, longReply)

    await unlink(harness.transcriptPath).catch(() => {})
    await writeFile(
      join(harness.logsDir, 'transcript.jsonl'),
      `${[
        agyUserLine(0, 'First prompt', 1),
        agyReplyLine(1, 'First reply', 2),
        agyUserLine(2, 'Second prompt', 3),
        agyReplyLine(3, longReply, 4),
        agyUserLine(4, 'Third external prompt', 20),
        agyReplyLine(5, 'Third external reply', 21)
      ].join('\n')}\n`,
      'utf8'
    )

    const opened = await harness.openAtRest()
    const items = await harness.readItems(opened.journal)
    const messages = items
      .filter((item) => item.body.kind === 'message')
      .map((item) =>
        item.body.kind === 'message'
          ? `${item.body.role}:${item.body.blocks[0]?.type === 'text' ? item.body.blocks[0].text : ''}`
          : ''
      )
    expect(messages[0]).toBe('user:First prompt')
    expect(messages[1]).toBe('assistant:First reply')
    expect(messages[2]).toBe('user:Second prompt')
    expect(messages[3]).toContain('[Orca: output truncated —')
    expect(messages[4]).toBe('user:Third external prompt')
    expect(messages[5]).toBe('assistant:Third external reply')
  })
})
