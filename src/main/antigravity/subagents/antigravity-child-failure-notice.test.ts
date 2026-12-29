import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp/acp-dialects/antigravity-dialect'
import type * as WatcherProcess from '../../filesystem/watcher-process/parcel-watcher-process'
import { subscribeViaWatcherProcess } from '../../filesystem/watcher-process/parcel-watcher-process'
import { AcpTimelineTranslator } from '../../acp/timeline/acp-timeline-translator'
import { parseParentTranscriptEntry } from './antigravity-child-parent-directives'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'

vi.mock('../../filesystem/watcher-process/parcel-watcher-process', async (original) => {
  const actual = await original<typeof WatcherProcess>()
  return {
    ...actual,
    subscribeViaWatcherProcess: vi.fn(actual.subscribeViaWatcherProcess)
  }
})

function queueNotice(brain: string, id: string, content: string, timestamp: string): void {
  const dir = join(brain, 'parent', '.system_generated', 'messages')
  mkdirSync(join(dir, 'undelivered'), { recursive: true })
  writeFileSync(
    join(dir, `${id}.json`),
    JSON.stringify({ id, recipient: 'parent', sender: 'system', timestamp, content })
  )
  writeFileSync(join(dir, 'undelivered', id), '')
}

const tempDirs: string[] = []

function makeTempBrain(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-agy-err-'))
  tempDirs.push(dir)
  return dir
}

function systemMessage(sender: string, body: string): string {
  return `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-15T15:23:51Z sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${body}\n</SYSTEM_MESSAGE>`
}

function failureNotice(role: string, childId: string, detail?: string): string {
  const notice = `The subagent ${role} (research) with id "${childId}" encountered an error and has either stopped or failed to start execution`
  return detail === undefined ? notice : `${notice}: ${detail}`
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

function setupObserver(
  brainDir: string,
  rootId: string,
  isParentTurnOpen?: () => boolean,
  maxTrackedChildren?: number
) {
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
      isParentTurnOpen,
      emit: (method, params) => {
        translator.notification(method, params, 2_000)
        evidence.push(...translator.subagents.drainEvidence())
      },
      now: () => 2_000
    },
    { brainDir, maxTrackedChildren }
  )
  return { parentTranscript, translator, evidence, observer: observer! }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Antigravity subagent system error notices', () => {
  it.each([
    ['idle', 'Subagent missing has gone idle.'],
    ['failed', failureNotice('Probe', 'missing')],
    ['stopped', '[Notice] All your subagents and background tasks have been stopped.']
  ])('only a confirmed send supersedes an older %s notice', async (_, notice) => {
    const brain = makeTempBrain()
    let open = true
    const { observer, parentTranscript, translator } = setupObserver(brain, 'parent', () => open)
    await observer.readyForTest
    const before = '2026-12-24T10:05:00Z'
    const during = '2026-12-24T10:05:20Z'
    const after = '2026-12-24T10:05:48Z'
    const ids = ['sent', 'missing']
    appendJsonLines(parentTranscript, [
      ...[...ids, 'new'].map((id) => ({
        type: 'GENERIC',
        created_at: id === 'new' ? after : before,
        content: `Created the following subagent:\n{"conversationId":"${id}"}`
      })),
      {
        type: 'PLANNER_RESPONSE',
        step_index: 5,
        created_at: before,
        tool_calls: ids.map((Recipient) => ({ name: 'send_message', args: { Recipient } }))
      }
    ])
    await observer.flushForTest!()
    for (const id of [...ids, 'new']) {
      queueNotice(brain, id, notice.replace('missing', id), during)
    }
    const send = { type: 'GENERIC', content: 'Message sent' }
    appendJsonLines(parentTranscript, [{ ...send, step_index: 6, created_at: after }])
    open = false
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual(['sent', 'new'])
    appendJsonLines(parentTranscript, [{ ...send, step_index: 7, created_at: during }])
    await observer.flushForTest!()
    observer.dispose()
    expect(translator.subagents.openIds).toEqual(['sent', 'new'])
  })

  it('finds a late failure after the inbox watcher could not start', async () => {
    vi.mocked(subscribeViaWatcherProcess).mockRejectedValueOnce(new Error('watch limit'))
    const brain = makeTempBrain()
    const { observer, parentTranscript, translator } = setupObserver(brain, 'parent')
    await observer.readyForTest
    appendJsonLines(parentTranscript, [
      { type: 'GENERIC', content: 'Created the following subagent:\n{"conversationId":"child"}' }
    ])
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual(['child'])
    queueNotice(brain, 'late', failureNotice('Probe', 'child'), '2026-12-24T10:05:00Z')
    await observer.flushForTest!()
    observer.dispose()
    expect(translator.subagents.openIds).toEqual([])
  })

  it('keeps an inbox idle notice through eviction and only restarts for a newer send', async () => {
    const brain = makeTempBrain()
    const { observer, parentTranscript, translator } = setupObserver(brain, 'parent', undefined, 1)
    await observer.readyForTest

    appendJsonLines(parentTranscript, [
      { type: 'GENERIC', content: 'Created the following subagent:\n{"conversationId":"child"}' },
      {
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'send_message', args: { Recipient: '"child"' } }]
      }
    ])
    queueNotice(brain, 'idle', 'Subagent child has gone idle.', '2026-12-24T10:05:00Z')
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([])

    appendJsonLines(parentTranscript, [
      { type: 'GENERIC', content: 'Created the following subagent:\n{"conversationId":"other"}' }
    ])
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual(['other'])

    appendJsonLines(parentTranscript, [
      { type: 'SYSTEM_MESSAGE', content: systemMessage('system', 'Subagent other has gone idle.') },
      {
        step_index: 3,
        type: 'GENERIC',
        created_at: '2026-12-24T10:04:00Z',
        content: 'Message sent'
      }
    ])
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual([])

    appendJsonLines(parentTranscript, [
      {
        step_index: 4,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'send_message', args: { Recipient: '"child"' } }]
      },
      {
        step_index: 5,
        type: 'GENERIC',
        created_at: '2026-12-24T10:06:00Z',
        content: 'Message sent'
      }
    ])
    await observer.flushForTest!()
    observer.dispose()
    expect(translator.subagents.openIds).toEqual(['child'])
  })

  it('settles only undelivered failures after the parent stops without another turn', async () => {
    const brainDir = makeTempBrain()
    const rootId = 'parent'
    let open = true
    const { parentTranscript, translator, evidence, observer } = setupObserver(
      brainDir,
      rootId,
      () => open
    )
    await observer.readyForTest
    const messages = join(brainDir, rootId, '.system_generated', 'messages')
    mkdirSync(join(messages, 'undelivered'), { recursive: true })
    for (const id of ['live', 'failed']) {
      appendJsonLines(parentTranscript, [
        { type: 'GENERIC', content: `Created the following subagent:\n{"conversationId":"${id}"}` }
      ])
      writeFileSync(
        join(messages, `${id}.json`),
        JSON.stringify({
          id,
          recipient: rootId,
          sender: 'system',
          timestamp: '2026-12-25T01:18:24.178245348Z',
          content: failureNotice('Probe', id, 'RESOURCE_EXHAUSTED')
        })
      )
    }
    writeFileSync(join(messages, 'undelivered', 'failed'), '')
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual(['live', 'failed'])
    open = false
    await observer.flushForTest!()
    expect(translator.subagents.openIds).toEqual(['live'])
    expect(evidence.filter((ev) => ev.type === 'ended')).toMatchObject([
      { handle: { id: 'failed' }, outcome: 'failed', lastMessage: 'RESOURCE_EXHAUSTED' }
    ])
    observer.dispose()
  })

  it('does not overwrite an already-completed subagent and clears stale error on wake', async () => {
    const brainDir = makeTempBrain()
    const rootId = '11111111-2222-4333-8444-555555555553'
    const completedId = '55555555-6666-4777-8888-999999999993'
    const retriedId = '66666666-7777-4888-8999-aaaaaaaaaaa3'
    const { parentTranscript, evidence, observer } = setupObserver(brainDir, rootId)

    await observer.flushForTest!()
    appendJsonLines(parentTranscript, [
      {
        step_index: 1,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${completedId}"}`
      },
      {
        step_index: 2,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage('system', `Subagent ${completedId} has gone idle.`)
      },
      {
        step_index: 3,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage('system', failureNotice('Explorer', completedId, 'late notice'))
      },
      {
        step_index: 4,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${retriedId}"}`
      },
      {
        step_index: 5,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage('system', failureNotice('Explorer', retriedId, 'transient failure'))
      }
    ])
    await observer.flushForTest!()

    const completedEnded = evidence.filter(
      (ev): ev is Extract<(typeof evidence)[number], { type: 'ended' }> =>
        ev.type === 'ended' && ev.handle.id === completedId
    )
    expect(completedEnded).toHaveLength(1)
    expect(completedEnded[0]?.outcome).toBe('succeeded')

    const failedRetriedEnded = evidence.find(
      (ev): ev is Extract<(typeof evidence)[number], { type: 'ended' }> =>
        ev.type === 'ended' && ev.handle.id === retriedId
    )
    expect(failedRetriedEnded).toMatchObject({
      outcome: 'failed',
      lastMessage: 'transient failure'
    })

    const priorCount = evidence.length
    appendJsonLines(parentTranscript, [
      {
        step_index: 6,
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'send_message', args: { Recipient: `"${retriedId}"` } }]
      }
    ])
    await observer.flushForTest!()

    expect(evidence.slice(priorCount)).toEqual([])
    appendJsonLines(parentTranscript, [{ step_index: 7, type: 'GENERIC', content: 'Message sent' }])
    await observer.flushForTest!()

    const wakeLive = evidence
      .slice(priorCount)
      .find(
        (ev): ev is Extract<(typeof evidence)[number], { type: 'live' }> =>
          ev.type === 'live' && ev.child.handle.id === retriedId
      )
    expect(wakeLive?.restart).toBe(true)
    expect(wakeLive?.child.handle.runId).toBeDefined()
    expect(wakeLive?.child.handle.runId).not.toBe(failedRetriedEnded?.handle.runId)

    const wakeCount = evidence.length
    appendJsonLines(parentTranscript, [
      {
        step_index: 8,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage('system', `Subagent ${retriedId} has gone idle.`)
      }
    ])
    await observer.flushForTest!()

    const retriedEnded = evidence
      .slice(wakeCount)
      .find(
        (ev): ev is Extract<(typeof evidence)[number], { type: 'ended' }> =>
          ev.type === 'ended' && ev.handle.id === retriedId
      )
    expect(retriedEnded).toMatchObject({ outcome: 'succeeded' })
    expect(retriedEnded?.lastMessage).toBeUndefined()
    observer.dispose()
  })

  it('requires sender=system before matching failure notices, including on long repeated bodies', async () => {
    const brainDir = makeTempBrain()
    const rootId = '11111111-2222-4333-8444-555555555554'
    const childA = '77777777-8888-4999-8aaa-bbbbbbbbbbb4'
    const childB = '88888888-9999-4aaa-8bbb-ccccccccccc4'
    const { parentTranscript, translator, evidence, observer } = setupObserver(brainDir, rootId)

    ensureChildTranscript(brainDir, childA, [
      { step_index: 0, type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Child A output.' }
    ])
    await observer.flushForTest!()
    appendJsonLines(parentTranscript, [
      {
        step_index: 1,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${childA}"}`
      },
      {
        step_index: 2,
        type: 'GENERIC',
        content: `Created the following subagent:\n{"conversationId": "${childB}"}`
      }
    ])
    await observer.flushForTest!()
    expect(new Set(translator.subagents.openIds)).toEqual(new Set([childA, childB]))

    // A child message quoting the failure wording (even with sender=system in the body) must route as child-message.
    appendJsonLines(parentTranscript, [
      {
        step_index: 3,
        type: 'SYSTEM_MESSAGE',
        content: systemMessage(
          childA,
          `${failureNotice('Explorer', childB, 'quoted')}\nsender=system`
        )
      }
    ])
    await observer.flushForTest!()

    expect(
      evidence.some(
        (ev) => ev.type === 'ended' && ev.handle.id === childA && ev.outcome === 'succeeded'
      )
    ).toBe(true)
    expect(evidence.some((ev) => ev.type === 'ended' && ev.handle.id === childB)).toBe(false)
    expect(translator.subagents.openIds).toEqual([childB])

    // Raw SYSTEM_MESSAGE without [Message] sender=system or huge repeated prefixes must not match or stall.
    expect(
      parseParentTranscriptEntry({
        type: 'SYSTEM_MESSAGE',
        content: failureNotice('Explorer', childB, 'unauthenticated')
      })
    ).toEqual([])
    expect(
      parseParentTranscriptEntry({
        type: 'SYSTEM_MESSAGE',
        content: systemMessage('system', 'The subagent '.repeat(10_000))
      })
    ).toEqual([])
    expect(
      parseParentTranscriptEntry({
        type: 'SYSTEM_MESSAGE',
        content: systemMessage(childA, `x${' '.repeat(40_000)}y`)
      })
    ).toEqual([{ kind: 'child-message', id: childA }])
    expect(
      parseParentTranscriptEntry({
        type: 'SYSTEM_MESSAGE',
        content: systemMessage(childA, 'Finished the research.\nSee the summary above.')
      })
    ).toEqual([{ kind: 'child-message', id: childA }])
    expect(
      parseParentTranscriptEntry({
        type: 'SYSTEM_MESSAGE',
        content: systemMessage(
          'system',
          failureNotice('Explorer', childB, 'RESOURCE_EXHAUSTED (code 429)')
        )
      })
    ).toEqual([{ kind: 'failed', id: childB, error: 'RESOURCE_EXHAUSTED (code 429)' }])
    observer.dispose()
  })
})

describe('Antigravity subagent that replies while its own work runs', () => {
  const task = 'child/task-3'
  const started = `Tool is running as a background task with task id: ${task}`
  const nested = 'Created the following subagent:\n{"conversationId":"nested"}'
  const command = { name: 'run_command', args: {} }

  async function reply(call: Record<string, unknown>, result: Record<string, unknown>) {
    const brain = makeTempBrain()
    let open = true
    const { observer, parentTranscript, translator } = setupObserver(brain, 'parent', () => open)
    await observer.readyForTest
    const childTranscript = ensureChildTranscript(brain, 'child', [
      { type: 'PLANNER_RESPONSE', step_index: 2, status: 'DONE', tool_calls: [call] },
      { type: 'GENERIC', step_index: 3, ...result },
      { type: 'PLANNER_RESPONSE', step_index: 4, status: 'DONE', content: 'Waiting.' }
    ])
    appendJsonLines(parentTranscript, [
      { type: 'GENERIC', content: 'Created the following subagent:\n{"conversationId":"child"}' },
      { type: 'SYSTEM_MESSAGE', content: systemMessage('child', 'Interim report') }
    ])
    await observer.flushForTest!()
    return {
      childTranscript,
      flush: () => observer.flushForTest!(),
      endParentTurn: () => {
        open = false
      },
      isWorking: () => translator.subagents.openIds.includes('child')
    }
  }

  it.each([
    ['command', command, { status: 'RUNNING', content: started }, task],
    ['nested subagent', { name: 'invoke_subagent' }, { status: 'DONE', content: nested }, 'nested']
  ])('stays working until its %s reports back', async (_, call, result, sender) => {
    const child = await reply(call, result)
    expect(child.isWorking()).toBe(true)
    appendJsonLines(child.childTranscript, [
      { type: 'SYSTEM_MESSAGE', content: systemMessage(sender, 'finished with result: ok') },
      { type: 'PLANNER_RESPONSE', step_index: 6, status: 'DONE', content: 'Done.' }
    ])
    await child.flush()
    expect(child.isWorking()).toBe(false)
  })

  it('is released with the parent turn when its command never reports back', async () => {
    const child = await reply(command, { status: 'RUNNING', content: started })
    appendJsonLines(child.childTranscript, [
      {
        type: 'SYSTEM_MESSAGE',
        content: systemMessage(task, 'Background command is still running after 90s: tail -f log')
      },
      { type: 'PLANNER_RESPONSE', step_index: 6, status: 'DONE', content: 'Still waiting.' }
    ])
    await child.flush()
    expect(child.isWorking()).toBe(true)
    child.endParentTurn()
    await child.flush()
    expect(child.isWorking()).toBe(false)
  })

  it.each([
    ['daemon', { name: 'run_command', args: { IsDaemon: 'true' } }],
    ['repeating schedule', { name: 'schedule', args: { CronExpression: '"*/5 * * * *"' } }]
  ])('does not wait for a %s', async (_, call) => {
    const child = await reply(call, { status: 'RUNNING', content: started })
    expect(child.isWorking()).toBe(false)
  })
})
