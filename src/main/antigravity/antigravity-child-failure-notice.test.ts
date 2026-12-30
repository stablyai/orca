import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { parseParentTranscriptEntry } from './antigravity-child-parent-directives'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'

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
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('Antigravity subagent system error notices', () => {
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
        step_index: 7,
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
