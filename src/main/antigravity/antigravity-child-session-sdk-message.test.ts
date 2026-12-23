import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { createAntigravityChildSessionObserver } from './antigravity-child-session-observer'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('antigravity child observer with the SDK message agy appends after a reply', () => {
  it('completes a replied subagent whose transcript ends with a content-less SYSTEM_SDK message', async () => {
    const brainDir = mkdtempSync(join(tmpdir(), 'orca-agy-sdk-'))
    tempDirs.push(brainDir)
    const rootId = '11111111-ffff-4aaa-8bbb-000000000007'
    const childId = '22222222-ffff-4aaa-8bbb-000000000007'
    const parentLog = join(brainDir, rootId, '.system_generated', 'logs', 'transcript.jsonl')
    const childLog = join(brainDir, childId, '.system_generated', 'logs', 'transcript.jsonl')
    mkdirSync(join(brainDir, rootId, '.system_generated', 'logs'), { recursive: true })
    mkdirSync(join(brainDir, childId, '.system_generated', 'logs'), { recursive: true })
    writeFileSync(parentLog, '')

    const translator = new AcpTimelineTranslator({
      sessionId: rootId,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    translator.openPrompt('turn-1', 1_000)
    let succeeded = false
    const observer = createAntigravityChildSessionObserver(
      {
        launch: { args: ['acp'], env: {} },
        providerSessionId: rootId,
        emit: (method, params) => {
          translator.notification(method, params, 2_000)
          for (const ev of translator.subagents.drainEvidence()) {
            if (ev.type === 'ended' && ev.handle.id === childId && ev.outcome === 'succeeded') {
              succeeded = true
            }
          }
        },
        now: () => 2_000
      },
      { brainDir }
    )

    try {
      await observer!.flushForTest!()
      appendFileSync(
        parentLog,
        `${JSON.stringify({
          step_index: 1,
          type: 'GENERIC',
          content: `Created the following subagent:\n{"conversationId": "${childId}"}`
        })}\n`
      )
      writeFileSync(
        childLog,
        `${JSON.stringify({
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          content: 'Finished work.'
        })}\n`
      )
      await observer!.flushForTest!()

      appendFileSync(
        childLog,
        `${JSON.stringify({
          step_index: 1,
          source: 'SYSTEM_SDK',
          type: 'SYSTEM_MESSAGE',
          status: 'DONE',
          created_at: '2026-12-21T06:41:27Z'
        })}\n`
      )
      appendFileSync(
        parentLog,
        `${JSON.stringify({
          step_index: 2,
          type: 'SYSTEM_MESSAGE',
          content: `<SYSTEM_MESSAGE>\n[Message] sender=${childId} content=Finished work.\n</SYSTEM_MESSAGE>`
        })}\n`
      )
      await observer!.flushForTest!()
      expect(succeeded).toBe(true)
    } finally {
      observer!.dispose()
    }
  })
})
