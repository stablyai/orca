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

it('feeds Tidy-up replies from externally continued Antigravity turns while keeping non-owner turns excluded', async () => {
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
  await live.close()

  await harness.writeTranscript([
    agyUserLine(0, 'Check build', 1),
    agyReplyLine(1, 'Build is green.', 2),
    agyUserLine(2, 'Deploy failed.', 5),
    agyReplyLine(3, 'Looking.', 6),
    agyUserLine(4, 'Ship release notes', 10),
    agyReplyLine(5, 'Release notes drafted.', 12),
    agyUserLine(6, 'Tag v2', 20),
    agyReplyLine(7, 'Tagged.', 22)
  ])

  const reopened = await harness.openAtRest()
  const items = await harness.readItems(reopened.journal)
  const step4User = items.find(
    (item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A4`
  )
  const step4Turn = items.find(
    (item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:turn%3Astep%3A4`
  )
  const step5Reply = items.find(
    (item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A5`
  )
  expect(step4User?.turnScope).toEqual({ kind: 'thread' })
  expect(step4Turn?.body).toMatchObject({
    kind: 'turn',
    state: 'completed',
    userItemId: step4User?.itemId
  })
  expect(step5Reply?.turnScope).toEqual({ kind: 'turn', turnItemId: step4Turn?.itemId })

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

  const cursorAfterReconcile = reopened.journal.cursor()
  await reopened.journal.close()

  const second = await harness.openAtRest()
  expect(second.journal.cursor()).toEqual(cursorAfterReconcile)
})

it('feeds Tidy-up replies from CLI-adopted Antigravity transcripts and keeps leading orphan replies excluded', async () => {
  const sessionId = 'session-antigravity-adopt-tidy-up'
  const harness = await setupHarness(sessionId)

  await harness.writeTranscript([
    agyReplyLine(0, 'Orphan reply.', 1),
    agyUserLine(1, 'Ship on Fridays.', 5),
    agyReplyLine(2, 'Noted, Fridays.', 7),
    agyUserLine(3, 'Keep diff small.', 10),
    agyReplyLine(4, 'Will do.', 12)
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
  const orphan = items.find(
    (item) => item.itemId === `legacy:antigravity:${PROVIDER_SESSION_ID}:step%3A0`
  )
  expect(orphan?.turnScope).toEqual({ kind: 'thread' })
  expect(items.filter((item) => item.body.kind === 'turn')).toHaveLength(2)

  const window = await live.reads.operationWindow({ observedSince: 0, withoutToolOutput: true })
  expect(ownerChatLines(window.snapshot, 0)).toEqual([
    { by: 'owner', text: 'Ship on Fridays.' },
    { by: 'bot', text: 'Noted, Fridays.' },
    { by: 'owner', text: 'Keep diff small.' },
    { by: 'bot', text: 'Will do.' }
  ])
  await live.close()
})
