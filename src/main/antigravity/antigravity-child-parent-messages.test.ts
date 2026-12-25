import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'

const tempDirs: string[] = []

function makeTempBrain(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-inbox-'))
  tempDirs.push(dir)
  return dir
}

function appendJsonLines(filePath: string, entries: Record<string, unknown>[]): void {
  appendFileSync(filePath, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
}

function ensureChildTranscript(
  brainDir: string,
  childId: string,
  entries: Record<string, unknown>[]
): string {
  const logDir = join(brainDir, childId, '.system_generated', 'logs')
  mkdirSync(logDir, { recursive: true })
  const logPath = join(logDir, 'transcript.jsonl')
  appendJsonLines(logPath, entries)
  return logPath
}

function messagesDir(brainDir: string, rootId: string): string {
  const dir = join(brainDir, rootId, '.system_generated', 'messages')
  mkdirSync(dir, { recursive: true })
  return dir
}

function writeInboxMessage(
  brainDir: string,
  rootId: string,
  messageId: string,
  payload: { sender: string; timestamp: string; content: string }
): void {
  writeFileSync(
    join(messagesDir(brainDir, rootId), `${messageId}.json`),
    JSON.stringify({
      id: messageId,
      recipient: rootId,
      priority: 'MESSAGE_PRIORITY_HIGH',
      ...payload
    })
  )
}

function writeReadJson(
  brainDir: string,
  rootId: string,
  content: Record<string, boolean> | string
): void {
  const filePath = join(messagesDir(brainDir, rootId), 'read.json')
  writeFileSync(filePath, typeof content === 'string' ? content : JSON.stringify(content))
}

function systemMessage(sender: string, timestamp: string, body: string): string {
  return `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=${timestamp} sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${body}\n</SYSTEM_MESSAGE>`
}

function failureNotice(role: string, childId: string, detail: string): string {
  return `The subagent ${role} (research) with id "${childId}" encountered an error and has either stopped or failed to start execution: ${detail}`
}

function writeSwarmMembers(
  brainDir: string,
  rootId: string,
  members: Record<string, Record<string, unknown>>
): void {
  const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
  mkdirSync(swarmDir, { recursive: true })
  writeFileSync(join(swarmDir, 'members.json'), JSON.stringify({ members }))
}

function setupObserver(brainDir: string, rootId: string) {
  const parentLogDir = join(brainDir, rootId, '.system_generated', 'logs')
  mkdirSync(parentLogDir, { recursive: true })
  const parentTranscript = join(parentLogDir, 'transcript.jsonl')
  writeFileSync(parentTranscript, '')

  const translator = new AcpTimelineTranslator({
    sessionId: rootId,
    dialect: ANTIGRAVITY_ACP_DIALECT
  })
  translator.openPrompt('prompt-1', 1_000)
  const evidence: ReturnType<AcpTimelineTranslator['subagents']['drainEvidence']> = []
  const observer = createAntigravityChildSessionObserver(
    {
      launch: { args: ['acp'], env: {} },
      providerSessionId: rootId,
      emit: (method, params) => {
        translator.notification(method, params, 2_000)
        evidence.push(...translator.subagents.drainEvidence())
      },
      now: () => 2_000
    },
    { brainDir }
  )
  return { parentTranscript, translator, evidence, observer: observer! }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Antigravity undelivered parent inbox messages', () => {
  it('settles replied, idle, and quota-failed subagents from unread messages/*.json and stays idempotent when later delivered', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'e2732a0d-2586-4be6-af21-7391d129ca39'
    const completedId = '22d98171-05fd-437e-9897-627a66e830e5'
    const idleId = 'a1b2c3d4-05fd-437e-9897-627a66e830e5'
    const failedWrapUpId = 'b3c7688d-09a2-4927-be93-f7d985e434ea'
    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)

    ensureChildTranscript(brainDir, completedId, [
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [
          { name: 'send_message', args: { Recipient: `"${rootId}"`, Message: '"Done"' } }
        ]
      },
      { step_index: 2, type: 'GENERIC', status: 'DONE', content: `Message sent to "${rootId}".` },
      { step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Review complete.' }
    ])
    ensureChildTranscript(brainDir, idleId, [
      { step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Finished.' }
    ])
    ensureChildTranscript(brainDir, failedWrapUpId, [
      {
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        tool_calls: [
          { name: 'send_message', args: { Recipient: `"${rootId}"`, Message: '"Report"' } }
        ]
      },
      { step_index: 2, type: 'GENERIC', status: 'DONE', content: `Message sent to "${rootId}".` }
    ])
    await observer.flushForTest!()

    appendJsonLines(parentTranscript, [
      {
        step_index: 1,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${completedId}"}`
      },
      {
        step_index: 2,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${idleId}"}`
      },
      {
        step_index: 3,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${failedWrapUpId}"}`
      }
    ])
    await observer.flushForTest!()
    expect(new Set(translator.subagents.openIds)).toEqual(
      new Set([completedId, idleId, failedWrapUpId])
    )

    const quotaError = 'RESOURCE_EXHAUSTED (code 429): usage limit reached'
    // Non-lifecycle messages and delivered messages are ignored; unread lifecycle notices settle immediately.
    writeInboxMessage(brainDir, rootId, '00000001-0000-4000-8000-000000000001', {
      sender: 'user',
      timestamp: '2026-12-18T12:00:00.000000Z',
      content: 'steer'
    })
    writeInboxMessage(brainDir, rootId, '00000002-0000-4000-8000-000000000002', {
      sender: `${rootId}/task-12`,
      timestamp: '2026-12-18T12:00:00.100000Z',
      content: 'Task finished'
    })
    writeInboxMessage(brainDir, rootId, '00000003-0000-4000-8000-000000000003', {
      sender: completedId,
      timestamp: '2026-12-18T12:00:01.100000Z',
      content: 'Done'
    })
    writeInboxMessage(brainDir, rootId, '00000004-0000-4000-8000-000000000004', {
      sender: 'system',
      timestamp: '2026-12-18T12:00:01.200000Z',
      content: `Subagent ${idleId} has gone idle.`
    })
    writeInboxMessage(brainDir, rootId, '00000005-0000-4000-8000-000000000005', {
      sender: failedWrapUpId,
      timestamp: '2026-12-18T12:00:01.300000Z',
      content: 'Report'
    })
    writeInboxMessage(brainDir, rootId, '00000006-0000-4000-8000-000000000006', {
      sender: 'system',
      timestamp: '2026-12-18T12:00:01.900000Z',
      content: failureNotice('Reviewer', failedWrapUpId, quotaError)
    })
    writeReadJson(brainDir, rootId, { '00000002-0000-4000-8000-000000000002': true })
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([])
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === completedId && ev.outcome === 'succeeded'
      )
    ).toBe(true)
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === idleId && ev.outcome === 'succeeded'
      )
    ).toBe(true)
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'ended' &&
          ev.handle.id === failedWrapUpId &&
          ev.outcome === 'failed' &&
          ev.lastMessage === quotaError
      )
    ).toBe(true)

    // Later, parent starts a turn: agy marks read.json, flushes transcript echoes, and wakes idleId.
    writeReadJson(brainDir, rootId, {
      '00000002-0000-4000-8000-000000000002': true,
      '00000003-0000-4000-8000-000000000003': true,
      '00000004-0000-4000-8000-000000000004': true,
      '00000005-0000-4000-8000-000000000005': true,
      '00000006-0000-4000-8000-000000000006': true
    })
    appendJsonLines(parentTranscript, [
      {
        step_index: 4,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage(
          'system',
          '2026-12-18T12:00:01Z',
          `Subagent ${idleId} has gone idle.`
        )
      },
      {
        step_index: 5,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage(
          'system',
          '2026-12-18T12:00:01Z',
          failureNotice('Reviewer', failedWrapUpId, quotaError)
        )
      },
      {
        step_index: 6,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'send_message', args: { Recipient: `"${idleId}"`, Message: '"Continue"' } }
        ]
      }
    ])
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([idleId])
    observer.dispose()
  })

  it('cancels a Swarm worker admitted in the same tick as an unread force-cancel, while sparing one revived after delivery', async () => {
    const brainDir = makeTempBrain()
    const rootId = '11111111-2222-4333-8444-aaaaaaaaaaaa'
    const workerId = '22222222-3333-4444-8555-bbbbbbbbbbbb'
    const replacementId = '33333333-4444-4555-8666-cccccccccccc'
    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)

    await observer.flushForTest!()

    // Worker admitted AND force-cancelled (unread) within the same poll tick -> must cancel immediately.
    const cancelNotice =
      '[Notice] All your subagents and background tasks have been stopped due to user force cancellation.'
    writeSwarmMembers(brainDir, rootId, {
      worker: { conversation_id: workerId, role: 'worker', phase: 'RUNNING', wake_mode: 'working' }
    })
    writeInboxMessage(brainDir, rootId, 'aaaa1111-1111-4111-8111-111111111111', {
      sender: 'system',
      timestamp: '2026-12-18T14:00:01.500000Z',
      content: cancelNotice
    })
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([])
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === workerId && ev.outcome === 'cancelled'
      )
    ).toBe(true)

    // Later user turn delivers that cancel (read.json + transcript echo) and revives worker + adds replacement in the same tick.
    writeReadJson(brainDir, rootId, { 'aaaa1111-1111-4111-8111-111111111111': true })
    appendJsonLines(parentTranscript, [
      {
        step_index: 1,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage('system', '2026-12-18T14:00:01Z', cancelNotice)
      }
    ])
    writeSwarmMembers(brainDir, rootId, {
      worker: { conversation_id: workerId, role: 'worker', phase: 'RUNNING', wake_mode: 'working' },
      replacement: {
        conversation_id: replacementId,
        role: 'worker',
        phase: 'RUNNING',
        wake_mode: 'working'
      }
    })
    await observer.flushForTest!()

    expect(new Set(translator.subagents.openIds)).toEqual(new Set([workerId, replacementId]))
    observer.dispose()
  })

  it('settles a subagent spawned in the same second as an unread cancel and preserves a post-delivery spawn in the same tick', async () => {
    const brainDir = makeTempBrain()
    const rootId = '44444444-5555-4666-8777-dddddddddddd'
    const cancelledSub = '55555555-6666-4777-8888-eeeeeeeeeeee'
    const freshSub = '66666666-7777-4888-8999-ffffffffffff'
    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)

    await observer.flushForTest!()

    const cancelNotice =
      '[Notice] All your subagents and background tasks have been stopped due to user force cancellation.'
    appendJsonLines(parentTranscript, [
      {
        step_index: 1,
        type: 'GENERIC',
        created_at: '2026-12-18T15:00:10Z',
        content: `Created the following subagent:\n{"conversationId": "${cancelledSub}"}`
      }
    ])
    writeInboxMessage(brainDir, rootId, 'bbbb2222-2222-4222-8222-222222222222', {
      sender: 'system',
      timestamp: '2026-12-18T15:00:10.500000Z',
      content: cancelNotice
    })
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([])
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === cancelledSub && ev.outcome === 'cancelled'
      )
    ).toBe(true)

    // Delivered cancel followed by a new spawn in the same second & same tick: read.json skips inbox replay.
    writeInboxMessage(brainDir, rootId, 'cccc3333-3333-4333-8333-333333333333', {
      sender: 'system',
      timestamp: '2026-12-18T15:05:10.100000Z',
      content: cancelNotice
    })
    writeReadJson(brainDir, rootId, {
      'bbbb2222-2222-4222-8222-222222222222': true,
      'cccc3333-3333-4333-8333-333333333333': true
    })
    appendJsonLines(parentTranscript, [
      {
        step_index: 2,
        type: 'SYSTEM_MESSAGE',
        created_at: '2026-12-18T15:05:10Z',
        content: systemMessage('system', '2026-12-18T15:05:10Z', cancelNotice)
      },
      {
        step_index: 3,
        type: 'GENERIC',
        created_at: '2026-12-18T15:05:10Z',
        content: `Created the following subagent:\n{"conversationId": "${freshSub}"}`
      }
    ])
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([freshSub])
    observer.dispose()
  })

  it('seeds pre-existing inbox files at attach time and fails closed until malformed read.json recovers', async () => {
    const brainDir = makeTempBrain()
    const rootId = '77777777-8888-4999-8aaa-111111111111'
    const liveSub = '88888888-9999-4aaa-8bbb-222222222222'

    // Pre-attach unread cancel must not replay after attach.
    writeInboxMessage(brainDir, rootId, 'dddd4444-4444-4444-8444-444444444444', {
      sender: 'system',
      timestamp: '2026-12-18T10:00:00.000000Z',
      content:
        '[Notice] All your subagents and background tasks have been stopped due to server restart.'
    })

    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)
    await observer.flushForTest!()

    appendJsonLines(parentTranscript, [
      {
        step_index: 1,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${liveSub}"}`
      }
    ])
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([liveSub])

    // Torn read.json: must fail closed and avoid applying inbox messages until read.json becomes valid.
    writeInboxMessage(brainDir, rootId, 'eeee5555-5555-4555-8555-555555555555', {
      sender: 'system',
      timestamp: '2026-12-18T10:05:00.000000Z',
      content: failureNotice('Auditor', liveSub, 'quota exceeded')
    })
    writeReadJson(brainDir, rootId, '{"partial":')
    const rjPath = join(messagesDir(brainDir, rootId), 'read.json')
    const oldTime = new Date(Date.now() - 10_000)
    utimesSync(rjPath, oldTime, oldTime)
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([liveSub])

    // Once read.json is rewritten validly (without eeee5555), the unread failure settles immediately.
    writeReadJson(brainDir, rootId, { 'dddd4444-4444-4444-8444-444444444444': true })
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([])
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'ended' &&
          ev.handle.id === liveSub &&
          ev.outcome === 'failed' &&
          ev.lastMessage === 'quota exceeded'
      )
    ).toBe(true)
    observer.dispose()
  })

  it('drains >32 unread files across ticks while applying failed notices before stop-all, and waits for chunked >2 MiB parent transcripts', async () => {
    const brainDir = makeTempBrain()
    const rootId = '99999999-aaaa-4bbb-8ccc-333333333333'
    const lateSpawnSub = 'aaaaaaaa-bbbb-4ccc-8ddd-444444444444'
    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)

    await observer.flushForTest!()

    // Append >2 MiB padding before the spawn so tick 1 only reads part of parent/transcript.jsonl.
    appendJsonLines(parentTranscript, [
      { step_index: 1, type: 'GENERIC', content: 'x'.repeat(2_200_000) },
      {
        step_index: 2,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${lateSpawnSub}"}`
      }
    ])
    // Write 35 unread files: a stop-all sorts first alphabetically, while the earlier failed notice sits in overflow.
    writeInboxMessage(brainDir, rootId, '00000000-0000-4000-8000-000000000000', {
      sender: 'system',
      timestamp: '2026-12-18T16:00:05.000000Z',
      content:
        '[Notice] All your subagents and background tasks have been stopped due to user force cancellation.'
    })
    for (let i = 1; i <= 33; i += 1) {
      const hex = i.toString(16).padStart(4, '0')
      writeInboxMessage(brainDir, rootId, `0000${hex}-0000-4000-8000-000000000001`, {
        sender: `${rootId}/task-${i}`,
        timestamp: `2026-12-18T16:00:00.${String(i).padStart(6, '0')}Z`,
        content: `Task ${i} done`
      })
    }
    writeInboxMessage(brainDir, rootId, 'ffffffff-ffff-4fff-8fff-ffffffffffff', {
      sender: 'system',
      timestamp: '2026-12-18T16:00:01.000000Z',
      content: failureNotice('Builder', lateSpawnSub, 'upstream crash')
    })

    // Tick 1: reads first 2 MiB of parent transcript (inbox deferred because transcript is not caught up).
    await observer.flushForTest!()
    // Tick 2: finishes parent transcript (spawns lateSpawnSub) and scans batch 1 (defers stop-all because overflow remains).
    await observer.flushForTest!()
    // Tick 3: scans overflow (applies failed notice before stop-all).
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([])
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'ended' &&
          ev.handle.id === lateSpawnSub &&
          ev.outcome === 'failed' &&
          ev.lastMessage === 'upstream crash'
      )
    ).toBe(true)
    observer.dispose()
  })

  it('spares revived Swarm workers on late cancel echoes, waits for partial JSONL lines, and keeps post-pause workers alive across pause/resume', async () => {
    const brainDir = makeTempBrain()
    const rootId = '11111111-aaaa-4bbb-8ccc-555555555551'
    const workerId = '22222222-aaaa-4bbb-8ccc-555555555552'
    const replacementId = '33333333-aaaa-4bbb-8ccc-555555555553'
    const postPauseId = '33333333-aaaa-4bbb-8ccc-555555555599'
    const splitSub = '44444444-aaaa-4bbb-8ccc-555555555554'
    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)

    await observer.flushForTest!()

    // 1) Worker is stopped by an unread force-cancel.
    const cancelNotice =
      '[Notice] All your subagents and background tasks have been stopped due to user force cancellation.'
    writeSwarmMembers(brainDir, rootId, {
      worker: { conversation_id: workerId, role: 'worker', phase: 'RUNNING', wake_mode: 'working' }
    })
    writeInboxMessage(brainDir, rootId, 'aaaa9999-1111-4111-8111-111111111111', {
      sender: 'system',
      timestamp: '2026-12-18T17:00:01.400000Z',
      content: cancelNotice
    })
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([])

    // 2) Revive worker + admit replacement BEFORE the delayed transcript echo lands on a later tick.
    writeReadJson(brainDir, rootId, { 'aaaa9999-1111-4111-8111-111111111111': true })
    writeSwarmMembers(brainDir, rootId, {
      worker: { conversation_id: workerId, role: 'worker', phase: 'RUNNING', wake_mode: 'working' },
      replacement: {
        conversation_id: replacementId,
        role: 'worker',
        phase: 'RUNNING',
        wake_mode: 'working'
      }
    })
    await observer.flushForTest!()
    expect(new Set(translator.subagents.openIds)).toEqual(new Set([workerId, replacementId]))

    // 3) Delayed echo arrives on the next tick -> already applied unread stop-all must not kill revived workers.
    appendJsonLines(parentTranscript, [
      {
        step_index: 1,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage('system', '2026-12-18T17:00:01Z', cancelNotice)
      }
    ])
    await observer.flushForTest!()
    expect(new Set(translator.subagents.openIds)).toEqual(new Set([workerId, replacementId]))

    // 4) Pause while a force-cancel gets delivered and a new worker appears -> resume must spare postPauseId (P1-3).
    observer.pause!()
    writeInboxMessage(brainDir, rootId, 'bbbb8888-2222-4222-8222-222222222222', {
      sender: 'system',
      timestamp: '2026-12-18T17:00:30.200000Z',
      content: cancelNotice
    })
    writeReadJson(brainDir, rootId, {
      'aaaa9999-1111-4111-8111-111111111111': true,
      'bbbb8888-2222-4222-8222-222222222222': true
    })
    appendJsonLines(parentTranscript, [
      {
        step_index: 2,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage('system', '2026-12-18T17:00:30Z', cancelNotice)
      }
    ])
    writeSwarmMembers(brainDir, rootId, {
      postPause: {
        conversation_id: postPauseId,
        role: 'worker',
        phase: 'RUNNING',
        wake_mode: 'working'
      }
    })
    observer.resume!()
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([postPauseId])

    // 5) Half-written spawn JSONL line + unread cancel must wait until line completes, then cancel splitSub (P1-1).
    const spawnLine = JSON.stringify({
      step_index: 3,
      type: 'GENERIC',
      content: `Created the following subagent:\n{"conversationId": "${splitSub}"}`
    })
    const half = Math.floor(spawnLine.length / 2)
    appendFileSync(parentTranscript, spawnLine.slice(0, half))
    writeInboxMessage(brainDir, rootId, 'bbbb9999-2222-4222-8222-222222222222', {
      sender: 'system',
      timestamp: '2026-12-18T17:01:00.200000Z',
      content: cancelNotice
    })
    await observer.flushForTest!()

    appendFileSync(parentTranscript, `${spawnLine.slice(half)}\n`)
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([])
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === splitSub && ev.outcome === 'cancelled'
      )
    ).toBe(true)
    observer.dispose()
  })

  it('stops active polling on overflow with blocked read.json, fails closed on invalid/vanished read.json, and preserves pre-attach baseline', async () => {
    const brainDir = makeTempBrain()
    const rootId = '55555555-aaaa-4bbb-8ccc-666666666665'
    const subId = '66666666-aaaa-4bbb-8ccc-666666666666'
    const cancelNotice =
      '[Notice] All your subagents and background tasks have been stopped due to user force cancellation.'

    // Pre-attach unread cancel in a temporarily unreadable messages directory (P1-6).
    writeInboxMessage(brainDir, rootId, 'cccc9999-3333-4333-8333-333333333333', {
      sender: 'system',
      timestamp: '2026-12-18T09:00:00.000000Z',
      content: cancelNotice
    })
    const dir = messagesDir(brainDir, rootId)
    const canTestChmod = process.platform !== 'win32' && process.getuid?.() !== 0
    if (canTestChmod) {
      chmodSync(dir, 0o000)
    }

    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)
    try {
      await observer.readyForTest
      if (canTestChmod) {
        chmodSync(dir, 0o700)
      }
      await observer.flushForTest!()

      appendJsonLines(parentTranscript, [
        {
          step_index: 1,
          type: 'GENERIC',
          content: `Created the following subagent:\n{"conversationId": "${subId}"}`
        }
      ])
      await observer.flushForTest!()
      expect(translator.subagents.openIds).toEqual([subId])

      // Non-boolean read.json must fail closed instead of treating a delivered cancel as unread (P1-4).
      writeInboxMessage(brainDir, rootId, 'dddd9999-4444-4444-8444-444444444444', {
        sender: 'system',
        timestamp: '2026-12-18T09:05:00.000000Z',
        content: cancelNotice
      })
      writeReadJson(brainDir, rootId, '{"dddd9999-4444-4444-8444-444444444444":"true"}')
      const rjPath = join(dir, 'read.json')
      const oldTime = new Date(Date.now() - 10_000)
      utimesSync(rjPath, oldTime, oldTime)
      await observer.flushForTest!()
      expect(translator.subagents.openIds).toEqual([subId])

      // Vanished read.json after previously observing it must fail closed and still recover after 3+ failed ticks (P1-4, P1-5).
      writeReadJson(brainDir, rootId, { 'dddd9999-4444-4444-8444-444444444444': true })
      await observer.flushForTest!()
      expect(translator.subagents.openIds).toEqual([subId])

      writeInboxMessage(brainDir, rootId, 'eeee9999-5555-4555-8555-555555555555', {
        sender: 'system',
        timestamp: '2026-12-18T09:06:00.000000Z',
        content: failureNotice('Checker', subId, 'real unread failure')
      })
      unlinkSync(rjPath)
      for (let i = 0; i < 4; i += 1) {
        await observer.flushForTest!()
      }
      expect(translator.subagents.openIds).toEqual([subId])

      writeReadJson(brainDir, rootId, { 'dddd9999-4444-4444-8444-444444444444': true })
      await observer.flushForTest!()
      expect(translator.subagents.openIds).toEqual([])
      expect(
        evidence.some(
          (ev) =>
            ev.type === 'ended' &&
            ev.handle.id === subId &&
            ev.outcome === 'failed' &&
            ev.lastMessage === 'real unread failure'
        )
      ).toBe(true)

      // Overflow (>32 unread) + stable corrupt read.json must let the real scheduler stop (P0-1).
      vi.useFakeTimers()
      try {
        let fakeNow = 50_000
        const schedObserver = createAntigravityChildSessionObserver(
          {
            launch: { args: ['acp'], env: {} },
            providerSessionId: rootId,
            emit: () => undefined,
            now: () => fakeNow
          },
          { brainDir, activePollMs: 1_000 }
        )!
        await schedObserver.readyForTest
        for (let i = 0; i < 34; i += 1) {
          const hex = i.toString(16).padStart(4, '0')
          writeInboxMessage(brainDir, rootId, `f000${hex}-0000-4000-8000-000000000001`, {
            sender: `${rootId}/task-${i}`,
            timestamp: `2026-12-18T09:10:00.${String(i).padStart(6, '0')}Z`,
            content: `Task ${i}`
          })
        }
        schedObserver.observeUpdate({ sessionUpdate: 'tool_call', title: 'invoke_subagent' })
        await vi.advanceTimersByTimeAsync(0)
        // Advance past PENDING_SPAWN_WINDOW_MS (20s) after making read.json stably corrupt.
        writeReadJson(brainDir, rootId, '{corrupt')
        utimesSync(rjPath, oldTime, oldTime)
        fakeNow += 25_000
        await vi.advanceTimersByTimeAsync(1_000)
        expect(vi.getTimerCount()).toBe(0)
        schedObserver.dispose()
      } finally {
        vi.useRealTimers()
      }
    } finally {
      if (canTestChmod) {
        chmodSync(dir, 0o700)
      }
      observer.dispose()
    }
  })
})
