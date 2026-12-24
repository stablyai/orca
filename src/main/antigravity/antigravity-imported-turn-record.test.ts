import { appendFile } from 'node:fs/promises'
import { afterEach, expect, it } from 'vitest'
import { ownerChatLines } from '../bots/bot-memory-tidy-up'
import { prepareAntigravityImport } from '../native-chat/agent-session-journal/history-import/journal-antigravity-import'
import {
  LEGACY_IMPORT_BLOCK_LIMITS,
  MAX_LEGACY_IMPORT_RETAINED_BYTES
} from '../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import {
  cleanupAntigravityReconcileHarnesses,
  seedCompletedNativeTurn,
  setupAntigravityReconcileHarness as setupHarness,
  TEST_NOW as NOW,
  TEST_PROVIDER_SESSION_ID as PROVIDER_SESSION_ID
} from './antigravity-transcript-reconcile.test-fixture'

afterEach(cleanupAntigravityReconcileHarnesses)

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

const agySystemMessageLine = (stepIndex: number, text: string, seconds: number) =>
  JSON.stringify({
    step_index: stepIndex,
    source: 'SYSTEM',
    type: 'SYSTEM_MESSAGE',
    status: 'DONE',
    created_at: at(seconds),
    content: text
  })

it('feeds Tidy-up replies from reconciled Antigravity turns while excluding non-owner turns and system wakeups', async () => {
  const sessionId = 'session-antigravity-reconcile-tidy-up'
  const harness = await setupHarness(sessionId)

  const live = await harness.openForWrite()
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-owner-1',
    prompt: 'Check build',
    reply: 'Build is green.',
    turnIndex: 1
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-mail-2',
    prompt: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Deploy failed.' }],
      from: { kind: 'agent', senders: [], orchestration: null }
    },
    reply: 'Looking.',
    turnIndex: 2
  })
  await seedCompletedNativeTurn(live, {
    sessionId,
    clientMessageId: 'msg-connector-3',
    prompt: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Issue opened.' }],
      origin: 'connector',
      memorySource: 'GitHub acme/app, carol'
    },
    reply: 'Triaging.',
    turnIndex: 3
  })
  await live.close()

  await harness.writeTranscript([
    agyUserLine(0, 'Check build', 1),
    agyReplyLine(1, 'Build is green.', 2),
    agyUserLine(2, 'Deploy failed.', 5),
    agyReplyLine(3, 'Looking.', 6),
    agyUserLine(4, 'Issue opened.', 8),
    agyReplyLine(5, 'Triaging.', 9),
    agyUserLine(6, 'Ship release notes', 10),
    agyReplyLine(7, 'Release notes drafted.', 12),
    agySystemMessageLine(8, '[Message] Background task finished', 15),
    agyReplyLine(9, 'Background job finished.', 16),
    agyUserLine(10, 'Tag v2', 20),
    agyReplyLine(11, 'Tagged.', 22)
  ])

  const reopened = await harness.openAtRest()
  const items = await harness.readItems(reopened.journal)
  const step6User = items.find(
    (item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A6`
  )
  const step6Turn = items.find(
    (item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:turn%3Astep%3A6`
  )
  const step7Reply = items.find(
    (item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A7`
  )
  const step9Wakeup = items.find(
    (item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A9`
  )
  expect(step6User?.turnScope).toEqual({ kind: 'thread' })
  expect(step6Turn?.body).toMatchObject({
    kind: 'turn',
    state: 'completed',
    userItemId: step6User?.itemId
  })
  expect(step7Reply?.turnScope).toEqual({ kind: 'turn', turnItemId: step6Turn?.itemId })
  expect(step9Wakeup?.turnScope).toEqual({ kind: 'thread' })

  const window = await reopened.journal.reads.operationWindow({
    observedSince: 0,
    withoutToolOutput: true
  })
  expect(ownerChatLines(window.snapshot, 0)).toEqual([
    { by: 'owner', text: 'Check build' },
    { by: 'bot', text: 'Build is green.' },
    { by: 'owner', text: 'Ship release notes' },
    { by: 'bot', text: 'Release notes drafted.' },
    { by: 'owner', text: 'Tag v2' },
    { by: 'bot', text: 'Tagged.' }
  ])

  // Repeated reconcile at rest stays idempotent.
  const cursorAfterReconcile = reopened.journal.cursor()
  await harness.refreshAtRest(reopened)
  expect(reopened.journal.cursor()).toEqual(cursorAfterReconcile)

  // Trailing imported-only assistant drift updates in place and keeps turn linkage intact.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check build', 1),
      agyReplyLine(1, 'Build is green.', 2),
      agyUserLine(2, 'Deploy failed.', 5),
      agyReplyLine(3, 'Looking.', 6),
      agyUserLine(4, 'Issue opened.', 8),
      agyReplyLine(5, 'Triaging.', 9),
      agyUserLine(6, 'Ship release notes', 10),
      agyReplyLine(7, 'Release notes drafted.', 12),
      agySystemMessageLine(8, '[Message] Background task finished', 15),
      agyReplyLine(9, 'Background job finished.', 16),
      agyUserLine(10, 'Tag v2', 20),
      agyReplyLine(11, 'Tagged v2.0.', 24)
    ],
    10
  )
  await harness.refreshAtRest(reopened)
  const updatedWindow = await reopened.journal.reads.operationWindow({
    observedSince: 0,
    withoutToolOutput: true
  })
  expect(ownerChatLines(updatedWindow.snapshot, 0)).toEqual([
    { by: 'owner', text: 'Check build' },
    { by: 'bot', text: 'Build is green.' },
    { by: 'owner', text: 'Ship release notes' },
    { by: 'bot', text: 'Release notes drafted.' },
    { by: 'owner', text: 'Tag v2' },
    { by: 'bot', text: 'Tagged v2.0.' }
  ])

  // Rewinding the trailing imported turn tombstones the old turn record and replaces it cleanly.
  await harness.writeTranscript(
    [
      agyUserLine(0, 'Check build', 1),
      agyReplyLine(1, 'Build is green.', 2),
      agyUserLine(2, 'Deploy failed.', 5),
      agyReplyLine(3, 'Looking.', 6),
      agyUserLine(4, 'Issue opened.', 8),
      agyReplyLine(5, 'Triaging.', 9),
      agyUserLine(6, 'Ship release notes', 10),
      agyReplyLine(7, 'Release notes drafted.', 12),
      agySystemMessageLine(8, '[Message] Background task finished', 15),
      agyReplyLine(9, 'Background job finished.', 16),
      agyUserLine(10, 'Hold v2 tag', 30),
      agyReplyLine(11, 'Holding tag.', 32)
    ],
    20
  )
  await harness.refreshAtRest(reopened)
  const rewoundWindow = await reopened.journal.reads.operationWindow({
    observedSince: 0,
    withoutToolOutput: true
  })
  expect(ownerChatLines(rewoundWindow.snapshot, 0)).toEqual([
    { by: 'owner', text: 'Check build' },
    { by: 'bot', text: 'Build is green.' },
    { by: 'owner', text: 'Ship release notes' },
    { by: 'bot', text: 'Release notes drafted.' },
    { by: 'owner', text: 'Hold v2 tag' },
    { by: 'bot', text: 'Holding tag.' }
  ])
})

it('feeds Tidy-up replies from CLI-adopted Antigravity transcripts while excluding orphans and system wakeups', async () => {
  const sessionId = 'session-antigravity-adopt-tidy-up'
  const harness = await setupHarness(sessionId)

  await harness.writeTranscript([
    agyReplyLine(0, 'Orphan reply.', 1),
    agyUserLine(1, 'Ship on Fridays.', 5),
    agyReplyLine(2, 'Noted, Fridays.', 7),
    agySystemMessageLine(3, '[Message] External timer fired', 8),
    agyReplyLine(4, 'Timer handled.', 9),
    agyUserLine(5, 'Wait for signal.', 10),
    agySystemMessageLine(6, '[Message] Signal arrived', 11),
    agyReplyLine(7, 'Signal processed.', 12),
    agyUserLine(8, 'Keep diff small.', 15),
    agyReplyLine(9, 'Will do.', 17),
    agyUserLine(10, 'One more note.', 20)
  ])

  const imported = await prepareAntigravityImport(
    PROVIDER_SESSION_ID,
    { filePath: harness.transcriptPath },
    LEGACY_IMPORT_BLOCK_LIMITS,
    MAX_LEGACY_IMPORT_RETAINED_BYTES
  )
  expect(imported.ok).toBe(true)
  if (!imported.ok) {
    return
  }

  const live = await harness.openForWrite()
  await live.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: 1,
    items: imported.items
  })

  const items = await harness.readItems(live)
  expect(
    items.find((item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A0`)
      ?.turnScope
  ).toEqual({ kind: 'thread' })
  expect(
    items.find((item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A4`)
      ?.turnScope
  ).toEqual({ kind: 'thread' })
  expect(
    items.find((item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A7`)
      ?.turnScope
  ).toEqual({ kind: 'thread' })
  expect(items.filter((item) => item.body.kind === 'turn')).toHaveLength(2)

  const window = await live.reads.operationWindow({ observedSince: 0, withoutToolOutput: true })
  expect(ownerChatLines(window.snapshot, 0)).toEqual([
    { by: 'owner', text: 'Ship on Fridays.' },
    { by: 'bot', text: 'Noted, Fridays.' },
    { by: 'owner', text: 'Wait for signal.' },
    { by: 'owner', text: 'Keep diff small.' },
    { by: 'bot', text: 'Will do.' },
    { by: 'owner', text: 'One more note.' }
  ])
  await live.close()

  // Tight retainedBytes budget stays bounded and drops any dangling turn whose user opener was evicted.
  const tightBudget = 1_100
  const bounded = await prepareAntigravityImport(
    PROVIDER_SESSION_ID,
    { filePath: harness.transcriptPath },
    LEGACY_IMPORT_BLOCK_LIMITS,
    tightBudget
  )
  expect(bounded.ok).toBe(true)
  if (!bounded.ok) {
    return
  }
  const totalBytes = bounded.items.reduce(
    (sum, item) => sum + Buffer.byteLength(JSON.stringify(item), 'utf8'),
    0
  )
  expect(totalBytes).toBeLessThanOrEqual(tightBudget)
  const boundedTurnIds = new Set(
    bounded.items
      .filter((item) => item.body.kind === 'turn')
      .map(
        (item) =>
          `legacy:antigravity:${PROVIDER_SESSION_ID}:${encodeURIComponent(item.identity.provider === 'legacy' ? item.identity.recordId : '')}`
      )
  )
  for (const item of bounded.items) {
    if (item.turnScope?.kind === 'turn') {
      expect(boundedTurnIds.has(item.turnScope.turnItemId)).toBe(true)
    }
  }
})

it('preserves system-message wakeup boundaries across incremental monolithic transcript checkpoints', async () => {
  const sessionId = 'session-antigravity-checkpoint-wakeup'
  const harness = await setupHarness(sessionId)

  await harness.writeTranscript([
    agyUserLine(0, 'Start monitor', 1),
    agyReplyLine(1, 'Monitor started.', 2),
    agySystemMessageLine(2, '[Message] Monitor alert', 5)
  ])
  const opened = await harness.openAtRest()

  // Append in place so the monolithic transcript reader resumes from its cached checkpoint.
  await appendFile(
    harness.transcriptPath,
    `${agyReplyLine(3, 'Handled monitor alert.', 6)}\n`,
    'utf8'
  )
  await harness.refreshAtRest(opened)

  const items = await harness.readItems(opened.journal)
  expect(
    items.find((item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A3`)
      ?.turnScope
  ).toEqual({ kind: 'thread' })

  const window = await opened.journal.reads.operationWindow({
    observedSince: 0,
    withoutToolOutput: true
  })
  expect(ownerChatLines(window.snapshot, 0)).toEqual([
    { by: 'owner', text: 'Start monitor' },
    { by: 'bot', text: 'Monitor started.' }
  ])
})
