import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareAntigravityImport } from './journal-antigravity-import'

const SESSION = '11111111-6007-4ca0-8b42-e3223c31ac7b'
const LIMITS = { inlineHeadBytes: 16 * 1024 }
const RETAINED_BYTES = 1024 * 1024

const userStep = (step: number, text: string) =>
  JSON.stringify({
    step_index: step,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>`
  })

const plannerStep = (
  step: number,
  options: { content?: string; status?: string; toolCalls?: unknown[] }
) =>
  JSON.stringify({
    step_index: step,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: options.status ?? 'DONE',
    ...(options.content !== undefined ? { content: options.content } : {}),
    ...(options.toolCalls !== undefined ? { tool_calls: options.toolCalls } : {})
  })

const toolResultStep = (step: number) =>
  JSON.stringify({
    step_index: step,
    source: 'MODEL',
    type: 'GENERIC',
    status: 'DONE',
    content: 'ok'
  })

const systemStep = (step: number, content: string) =>
  JSON.stringify({
    step_index: step,
    source: 'SYSTEM',
    type: 'SYSTEM_MESSAGE',
    status: 'DONE',
    content
  })

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-agy-import-'))
})

afterEach(async () => rm(root, { recursive: true, force: true }))

describe('prepareAntigravityImport forkTipItemIds', () => {
  it('marks the latest turn settled across chunks and cached reads only after its terminal step finishes', async () => {
    const logsDir = join(root, 'brain', SESSION, '.system_generated', 'logs')
    const chunkDir = join(logsDir, 'chunks', 'transcript_full')
    await mkdir(chunkDir, { recursive: true })

    const chunk0 = join(chunkDir, '000000.jsonl')
    const chunk1 = join(chunkDir, '000001.jsonl')
    await writeFile(
      chunk0,
      `${[userStep(0, 'hello'), plannerStep(1, { toolCalls: [{ name: 'read_file' }] })].join('\n')}\n`
    )
    await writeFile(
      chunk1,
      `${[toolResultStep(2), plannerStep(3, { content: 'done reply' })].join('\n')}\n`
    )

    const chunked = await prepareAntigravityImport(
      SESSION,
      { filePaths: [chunk0, chunk1] },
      LIMITS,
      RETAINED_BYTES
    )
    expect(chunked.ok && chunked.forkTipItemIds).toEqual([
      `legacy:antigravity:${SESSION}:step%3A0`,
      `legacy:antigravity:${SESSION}:step%3A1`,
      `legacy:antigravity:${SESSION}:step%3A2`,
      `legacy:antigravity:${SESSION}:step%3A3`
    ])

    const single = join(logsDir, 'transcript_full.jsonl')
    await writeFile(
      single,
      `${[userStep(0, 'hello'), plannerStep(1, { content: 'cached reply' })].join('\n')}\n`
    )
    const primed = await prepareAntigravityImport(
      SESSION,
      { filePath: single, cachePrepared: true },
      LIMITS,
      RETAINED_BYTES
    )
    const fromCache = await prepareAntigravityImport(
      SESSION,
      { filePath: single },
      LIMITS,
      RETAINED_BYTES
    )
    expect(primed.ok && primed.forkTipItemIds).toEqual([
      `legacy:antigravity:${SESSION}:step%3A0`,
      `legacy:antigravity:${SESSION}:step%3A1`
    ])
    expect(fromCache.ok && fromCache.forkTipItemIds).toEqual([
      `legacy:antigravity:${SESSION}:step%3A0`,
      `legacy:antigravity:${SESSION}:step%3A1`
    ])
  })

  it('refuses forkTipItemIds while tool calls or background wakeups are still running', async () => {
    const logsDir = join(root, 'brain', SESSION, '.system_generated', 'logs')
    await mkdir(logsDir, { recursive: true })
    const transcript = join(logsDir, 'transcript_full.jsonl')

    await writeFile(
      transcript,
      `${[
        userStep(0, 'run tool'),
        plannerStep(1, { content: 'checking...', toolCalls: [{ name: 'run_command' }] }),
        toolResultStep(2)
      ].join('\n')}\n`
    )
    const midTool = await prepareAntigravityImport(
      SESSION,
      { filePath: transcript },
      LIMITS,
      RETAINED_BYTES
    )
    expect(midTool.ok && midTool.forkTipItemIds).toEqual([])

    await writeFile(
      transcript,
      `${[
        userStep(0, 'start task'),
        plannerStep(1, { content: 'waiting for background task' }),
        systemStep(2, 'Task id "task-1" finished with result: exit 0')
      ].join('\n')}\n`
    )
    const midWakeup = await prepareAntigravityImport(
      SESSION,
      { filePath: transcript },
      LIMITS,
      RETAINED_BYTES
    )
    expect(midWakeup.ok && midWakeup.forkTipItemIds).toEqual([])

    await writeFile(
      transcript,
      `${[
        userStep(0, 'start task'),
        plannerStep(1, { content: 'interrupted', toolCalls: [{ name: 'run_command' }] }),
        systemStep(
          2,
          '[Notice] All your subagents and background tasks have been stopped due to server restart.'
        )
      ].join('\n')}\n`
    )
    const stoppedByRestart = await prepareAntigravityImport(
      SESSION,
      { filePath: transcript },
      LIMITS,
      RETAINED_BYTES
    )
    expect(stoppedByRestart.ok && stoppedByRestart.forkTipItemIds).toEqual([
      `legacy:antigravity:${SESSION}:step%3A0`,
      `legacy:antigravity:${SESSION}:step%3A1`,
      `legacy:antigravity:${SESSION}:step%3A2`
    ])
  })
})
