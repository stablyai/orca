import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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

function writeInboxMessage(
  brainDir: string,
  rootId: string,
  messageId: string,
  payload: { sender: string; timestamp: string; content: string }
): void {
  const dir = join(brainDir, rootId, '.system_generated', 'messages')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, `${messageId}.json`),
    JSON.stringify({
      id: messageId,
      recipient: rootId,
      priority: 'MESSAGE_PRIORITY_HIGH',
      ...payload
    })
  )
}

function systemMessage(sender: string, timestamp: string, body: string): string {
  return `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=${timestamp} sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${body}\n</SYSTEM_MESSAGE>`
}

function failureNotice(role: string, childId: string, detail: string): string {
  return `The subagent ${role} (research) with id "${childId}" encountered an error and has either stopped or failed to start execution: ${detail}`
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
  it('settles replied and quota-failed subagents from messages/*.json when the parent never starts a turn', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'e2732a0d-2586-4be6-af21-7391d129ca39'
    const completedId = '22d98171-05fd-437e-9897-627a66e830e5'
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
      {
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: 'Quality review complete.'
      }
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
        content: `Created the following subagent:\n{"conversationId": "${failedWrapUpId}"}`
      }
    ])
    await observer.flushForTest!()
    expect(new Set(translator.subagents.openIds)).toEqual(new Set([completedId, failedWrapUpId]))

    // Write failure notice with a numerically earlier filename than the reply to verify timestamp ordering,
    // plus read.json, a user steer, and a background-task completion that must be ignored.
    const msgDir = join(brainDir, rootId, '.system_generated', 'messages')
    mkdirSync(msgDir, { recursive: true })
    writeFileSync(join(msgDir, 'read.json'), JSON.stringify({}))
    writeInboxMessage(brainDir, rootId, '00000001-0000-4000-8000-000000000001', {
      sender: 'system',
      timestamp: '2026-12-17T04:36:06.847023Z',
      content: failureNotice(
        'Firstcamp Approval Reviewer',
        failedWrapUpId,
        'RESOURCE_EXHAUSTED (code 429): 5-hour third-party usage limit reached.'
      )
    })
    writeInboxMessage(brainDir, rootId, 'ffffffff-0000-4000-8000-000000000002', {
      sender: failedWrapUpId,
      timestamp: '2026-12-17T04:36:06.009123Z',
      content: 'V79 G1 review findings'
    })
    writeInboxMessage(brainDir, rootId, '11111111-0000-4000-8000-000000000003', {
      sender: completedId,
      timestamp: '2026-12-17T04:34:47.043699Z',
      content: 'V79 quality review findings'
    })
    writeInboxMessage(brainDir, rootId, '22222222-0000-4000-8000-000000000004', {
      sender: 'user',
      timestamp: '2026-12-17T04:36:07.000000Z',
      content: ''
    })
    writeInboxMessage(brainDir, rootId, '33333333-0000-4000-8000-000000000005', {
      sender: `${rootId}/task-77`,
      timestamp: '2026-12-17T04:43:07.740085Z',
      content: 'Check on the 4 review subagents'
    })

    // Parent transcript receives NO SYSTEM_MESSAGE because the parent session hit its usage limit.
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([])
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === completedId && ev.outcome === 'succeeded'
      )
    ).toBe(true)
    expect(
      evidence.some(
        (ev) =>
          ev.type === 'ended' &&
          ev.handle.id === failedWrapUpId &&
          ev.outcome === 'failed' &&
          ev.lastMessage ===
            'RESOURCE_EXHAUSTED (code 429): 5-hour third-party usage limit reached.'
      )
    ).toBe(true)
    observer.dispose()
  })

  it('settles force-cancelled subagents from messages/*.json without letting the delayed transcript echo stop a later run', async () => {
    const brainDir = makeTempBrain()
    const rootId = '748c7dfd-6054-466f-a619-798975b28239'
    const firstChild = 'efa09484-5257-41a1-865e-df5c02beef81'
    const laterChild = 'e08f595a-2a21-4d1e-94d9-676ca857b739'
    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)

    await observer.flushForTest!()
    appendJsonLines(parentTranscript, [
      {
        step_index: 1,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${firstChild}"}`
      }
    ])
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([firstChild])

    const stopNotice =
      '[Notice] All your subagents and background tasks have been stopped due to user force cancellation.'
    writeInboxMessage(brainDir, rootId, '48967237-2387-4b8f-9b1c-3cf077199342', {
      sender: 'system',
      timestamp: '2026-12-17T03:25:01.833099Z',
      content: stopNotice
    })
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([])
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === firstChild && ev.outcome === 'cancelled'
      )
    ).toBe(true)

    // A new Swarm worker starts before the parent's next turn dequeues the old 03:25:01Z stop notice.
    const swarmDir = join(brainDir, rootId, '.system_generated', 'swarm')
    mkdirSync(swarmDir, { recursive: true })
    writeFileSync(
      join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          reviewer: {
            conversation_id: laterChild,
            role: 'worker',
            phase: 'RUNNING',
            wake_mode: 'working'
          }
        }
      })
    )
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([laterChild])

    // Next user turn flushes the already-consumed 03:25:01Z notice into parent/transcript.jsonl.
    appendJsonLines(parentTranscript, [
      { step_index: 2, type: 'USER_INPUT', content: 'Resume review' },
      {
        step_index: 3,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage('system', '2026-12-17T03:25:01Z', stopNotice)
      }
    ])
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([laterChild])
    observer.dispose()
  })

  it('ignores pre-existing inbox files at attach seed time while applying new post-attach notices', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const childId = '12345678-1234-4234-8234-123456789012'

    // Historical stop notice existed on disk before this observer attached.
    writeInboxMessage(brainDir, rootId, '00000000-1111-4222-8333-444444444444', {
      sender: 'system',
      timestamp: '2026-12-16T01:00:00.000000Z',
      content:
        '[Notice] All your subagents and background tasks have been stopped due to server restart.'
    })

    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)
    await observer.flushForTest!()

    appendJsonLines(parentTranscript, [
      {
        step_index: 1,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${childId}"}`
      }
    ])
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([childId])

    // Post-attach idle notice arrives only in messages/*.json and settles the subagent.
    writeInboxMessage(brainDir, rootId, '99999999-1111-4222-8333-444444444444', {
      sender: 'system',
      timestamp: '2026-12-18T13:40:00.100000Z',
      content: `Subagent ${childId} has gone idle.`
    })
    await observer.flushForTest!()

    expect(translator.subagents.openIds).toEqual([])
    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === childId && ev.outcome === 'succeeded'
      )
    ).toBe(true)
    observer.dispose()
  })
})
