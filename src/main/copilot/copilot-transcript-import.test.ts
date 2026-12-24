import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { COPILOT_TRANSCRIPT_IMPORT } from './copilot-transcript-import'
import {
  createCopilotTranscriptDecoder,
  decodeCopilotTranscriptLine
} from '../native-chat/transcript-decoding/transcript-line-decoders-copilot'
import { prepareLegacyTranscriptImport } from '../native-chat/agent-session-journal/history-import/journal-legacy-import'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('decodeCopilotTranscriptLine', () => {
  it('decodes main-thread messages, stringified tool args, and error messages while skipping memory/autopilot synthetic and subagent rows', () => {
    const lines = [
      JSON.stringify({
        type: 'session.start',
        data: { sessionId: 'sess-1', context: { cwd: '/repo' } }
      }),
      JSON.stringify({
        type: 'user.message',
        id: 'u-mem',
        timestamp: '2026-11-27T21:36:44.000Z',
        data: { content: '', source: 'memory', transformedContent: '<memories>none</memories>' }
      }),
      JSON.stringify({
        type: 'user.message',
        id: 'u-auto',
        timestamp: '2026-11-27T21:36:44.250Z',
        data: {
          content: '',
          source: 'autopilot',
          transformedContent:
            '<current_datetime>2026-11-27T13:36:44-08:00</current_datetime>\n\nYou have not yet marked the task as complete.'
        }
      }),
      JSON.stringify({
        type: 'user.message',
        id: 'u-sub',
        agentId: 'agent-1',
        timestamp: '2026-11-27T21:36:44.500Z',
        data: { content: 'Subagent task', source: 'agent-1' }
      }),
      JSON.stringify({
        type: 'user.message',
        id: 'u-1',
        timestamp: '2026-11-27T21:36:45.000Z',
        data: { content: '  Inspect package.json' }
      }),
      JSON.stringify({
        type: 'assistant.message',
        id: 'a-sub',
        agentId: 'agent-1',
        timestamp: '2026-11-27T21:36:45.500Z',
        data: { content: 'Subagent reply', parentToolCallId: 'tc-parent' }
      }),
      JSON.stringify({
        type: 'assistant.message',
        id: 'a-1',
        timestamp: '2026-11-27T21:36:46.000Z',
        data: {
          model: 'claude-opus-5.5',
          content: 'Checking now.',
          toolRequests: [{ toolCallId: 'tc-1', name: 'view', arguments: '{"path":"package.json"}' }]
        }
      }),
      JSON.stringify({
        type: 'tool.execution_start',
        id: 'ts-1',
        data: { toolCallId: 'tc-1', toolName: 'view' }
      }),
      JSON.stringify({
        type: 'tool.execution_complete',
        id: 'te-1',
        timestamp: '2026-11-27T21:36:47.000Z',
        data: {
          toolCallId: 'tc-1',
          success: false,
          result: null,
          error: { message: 'Path does not exist', code: 'failure' }
        }
      })
    ]

    const decoded = lines
      .map((line, i) => decodeCopilotTranscriptLine(line, `line-${i}`))
      .filter((entry) => entry !== null)

    expect(decoded).toEqual([
      {
        id: 'line-4:u-1',
        role: 'user',
        blocks: [{ type: 'text', text: '  Inspect package.json' }],
        timestamp: Date.parse('2026-11-27T21:36:45.000Z'),
        source: 'transcript'
      },
      {
        id: 'line-6:a-1',
        role: 'assistant',
        model: 'claude-opus-5.5',
        blocks: [
          { type: 'text', text: 'Checking now.' },
          { type: 'tool-call', name: 'view', input: { path: 'package.json' }, callId: 'tc-1' }
        ],
        timestamp: Date.parse('2026-11-27T21:36:46.000Z'),
        source: 'transcript'
      },
      {
        id: 'line-8:te-1',
        role: 'tool',
        blocks: [
          {
            type: 'tool-result',
            output: 'Path does not exist',
            callId: 'tc-1',
            isError: true
          }
        ],
        timestamp: Date.parse('2026-11-27T21:36:47.000Z'),
        source: 'transcript'
      }
    ])
  })

  const line = (record: Record<string, unknown>): string => JSON.stringify(record)

  it('renders an autopilot task_complete summary as an assistant message when no assistant record repeats it', () => {
    const lines = [
      line({
        type: 'user.message',
        id: 'u-1',
        timestamp: '2026-11-27T21:36:45.000Z',
        data: { content: 'Fix the build' }
      }),
      line({
        type: 'session.task_complete',
        id: 'tc-1',
        timestamp: '2026-11-27T21:36:48.000Z',
        data: { summary: 'Build fixed by pinning the dependency.' }
      })
    ]
    const decode = createCopilotTranscriptDecoder()
    const decoded = lines
      .map((entry, i) => decode(entry, `line-${i}`))
      .filter((entry) => entry !== null)

    expect(decoded).toEqual([
      {
        id: 'line-0:u-1',
        role: 'user',
        blocks: [{ type: 'text', text: 'Fix the build' }],
        timestamp: Date.parse('2026-11-27T21:36:45.000Z'),
        source: 'transcript'
      },
      {
        id: 'line-1:tc-1',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Build fixed by pinning the dependency.' }],
        timestamp: Date.parse('2026-11-27T21:36:48.000Z'),
        source: 'transcript',
        taskCompleteSummary: true
      }
    ])
    expect(decodeCopilotTranscriptLine(lines[1], 'line-1')?.role).toBe('assistant')
  })

  it('does not duplicate a task_complete summary that repeats the last assistant text, in either scan direction', () => {
    const user = line({
      type: 'user.message',
      id: 'u-1',
      timestamp: '2026-11-27T21:36:45.000Z',
      data: { content: 'Fix the build' }
    })
    const assistant = line({
      type: 'assistant.message',
      id: 'a-1',
      timestamp: '2026-11-27T21:36:46.000Z',
      data: {
        content: 'Build fixed by pinning the dependency.',
        toolRequests: [
          { name: 'run_terminal', toolCallId: 'call-1', arguments: '{"command":"npm test"}' }
        ]
      }
    })
    const complete = line({
      type: 'session.task_complete',
      id: 'tc-1',
      timestamp: '2026-11-27T21:36:48.000Z',
      data: { summary: 'Build fixed by pinning the dependency.' }
    })
    const decodeAll = (ordered: string[]) => {
      const decode = createCopilotTranscriptDecoder()
      return ordered.map((entry, i) => decode(entry, `line-${i}`)).filter((entry) => entry !== null)
    }

    const forward = decodeAll([user, assistant, complete])
    expect(forward.map((entry) => entry.role)).toEqual(['user', 'assistant'])
    expect(forward[1].id).toBe('line-1:a-1')

    // Tail scans decode newest first, so the completion record arrives before the assistant row.
    // The reverse decoder holds it and still surfaces the assistant row as the canonical answer.
    const reverseDecode = createCopilotTranscriptDecoder('reverse')
    const reverse = [complete, assistant, user]
      .map((entry, i) => reverseDecode(entry, `line-${i}`))
      .filter((entry) => entry !== null)
    const flushedReverse = reverseDecode('', 'line-flush')
    if (flushedReverse) {
      reverse.push(flushedReverse)
    }
    expect(reverse.map((entry) => entry.role)).toEqual(['assistant', 'user'])
    expect(reverse[0].id).toBe('line-1:a-1')
    // The canonical row is the assistant record in both directions, tool blocks included.
    expect(reverse[0].blocks).toEqual(forward[1].blocks)
    expect(reverse[0].blocks).toContainEqual({
      type: 'tool-call',
      name: 'run_terminal',
      input: { command: 'npm test' },
      callId: 'call-1'
    })

    const differentSummary = line({
      type: 'session.task_complete',
      id: 'tc-2',
      timestamp: '2026-11-27T21:36:49.000Z',
      data: { summary: 'Build fixed; see the pinned version in the lockfile.' }
    })
    const distinct = decodeAll([user, assistant, differentSummary])
    expect(distinct.map((entry) => entry.role)).toEqual(['user', 'assistant', 'assistant'])
  })

  it('a tool-only nearest assistant clears the completion comparison in both directions', () => {
    const user = line({
      type: 'user.message',
      id: 'u-1',
      timestamp: '2026-11-27T21:36:45.000Z',
      data: { content: 'Fix the build' }
    })
    const assistant = line({
      type: 'assistant.message',
      id: 'a-1',
      timestamp: '2026-11-27T21:36:46.000Z',
      data: { content: 'Build fixed by pinning the dependency.' }
    })
    const toolOnly = line({
      type: 'assistant.message',
      id: 'a-tool',
      timestamp: '2026-11-27T21:36:47.000Z',
      data: {
        content: '',
        toolRequests: [{ name: 'run_terminal', toolCallId: 'call-1', arguments: '{}' }]
      }
    })
    const complete = line({
      type: 'session.task_complete',
      id: 'tc-1',
      timestamp: '2026-11-27T21:36:48.000Z',
      data: { summary: 'Build fixed by pinning the dependency.' }
    })
    const drain = (
      decode: ReturnType<typeof createCopilotTranscriptDecoder>,
      ordered: string[]
    ): string[] => {
      const emitted = ordered
        .map((entry, i) => decode(entry, `line-${i}`))
        .filter((entry) => entry !== null)
      const flushed = decode('', 'line-flush')
      if (flushed) {
        emitted.push(flushed)
      }
      return emitted.map((entry) => entry.id)
    }
    expect(
      drain(createCopilotTranscriptDecoder('reverse'), [complete, toolOnly, assistant, user])
    ).toEqual(['line-0:tc-1', 'line-1:a-tool', 'line-2:a-1', 'line-3:u-1'])
    // Forward: the tool-only record after the suppressed completion clears the comparison, so a
    // later identical assistant text is retained rather than suppressed.
    expect(
      drain(createCopilotTranscriptDecoder(), [user, assistant, complete, toolOnly, assistant])
    ).toEqual(['line-0:u-1', 'line-1:a-1', 'line-3:a-tool', 'line-4:a-1'])
    // Forward: the tool-only record is the nearest assistant, so a completion repeating an
    // earlier assistant's text is retained, matching the reverse scan above.
    expect(drain(createCopilotTranscriptDecoder(), [user, assistant, toolOnly, complete])).toEqual([
      'line-0:u-1',
      'line-1:a-1',
      'line-2:a-tool',
      'line-3:tc-1'
    ])
  })

  it('a held completion keeps source order ahead of intervening rows in a reverse scan', () => {
    const user = line({
      type: 'user.message',
      id: 'u-1',
      timestamp: '2026-11-27T21:36:45.000Z',
      data: { content: 'Fix the build' }
    })
    const toolOnly = line({
      type: 'assistant.message',
      id: 'a-tool',
      timestamp: '2026-11-27T21:36:46.000Z',
      data: {
        content: '',
        toolRequests: [{ name: 'run_terminal', toolCallId: 'call-1', arguments: '{}' }]
      }
    })
    const toolResult = line({
      type: 'tool.execution_complete',
      id: 't-1',
      timestamp: '2026-11-27T21:36:47.000Z',
      data: { toolCallId: 'call-1', success: true, result: { content: 'ok' } }
    })
    const complete = line({
      type: 'session.task_complete',
      id: 'tc-1',
      timestamp: '2026-11-27T21:36:48.000Z',
      data: { summary: 'Done.' }
    })
    const decode = createCopilotTranscriptDecoder('reverse')
    const emitted = [complete, toolResult, toolOnly, user]
      .map((entry, i) => decode(entry, `line-${i}`))
      .filter((entry) => entry !== null)
    for (;;) {
      const flushed = decode('', 'line-flush')
      if (!flushed) {
        break
      }
      emitted.push(flushed)
    }
    expect(emitted.map((entry) => entry.id)).toEqual([
      'line-0:tc-1',
      'line-1:t-1',
      'line-2:a-tool',
      'line-3:u-1'
    ])
  })

  it('snapshot priming stops at the latest user turn', () => {
    const user1 = line({
      type: 'user.message',
      id: 'u-1',
      timestamp: '2026-11-27T21:36:45.000Z',
      data: { content: 'First question' }
    })
    const assistant = line({
      type: 'assistant.message',
      id: 'a-1',
      timestamp: '2026-11-27T21:36:46.000Z',
      data: { content: 'Same answer.' }
    })
    const user2 = line({
      type: 'user.message',
      id: 'u-2',
      timestamp: '2026-11-27T21:36:47.000Z',
      data: { content: 'Second question' }
    })
    const complete = line({
      type: 'session.task_complete',
      id: 'tc-1',
      timestamp: '2026-11-27T21:36:48.000Z',
      data: { summary: 'Same answer.' }
    })
    const decode = createCopilotTranscriptDecoder()
    decode.primeFromSnapshot([
      decodeCopilotTranscriptLine(user1, 'line-u1')!,
      decodeCopilotTranscriptLine(assistant, 'line-a1')!,
      decodeCopilotTranscriptLine(user2, 'line-u2')!
    ])
    expect(decode(complete, 'line-0')?.id).toBe('line-0:tc-1')
  })

  it('a reverse scan keeps an earlier completion when a second completion replaces it', () => {
    const completeB = line({
      type: 'session.task_complete',
      id: 'tc-b',
      timestamp: '2026-11-27T21:36:47.000Z',
      data: { summary: 'First completion.' }
    })
    const completeA = line({
      type: 'session.task_complete',
      id: 'tc-a',
      timestamp: '2026-11-27T21:36:48.000Z',
      data: { summary: 'Second completion.' }
    })
    const assistant = line({
      type: 'assistant.message',
      id: 'a-1',
      timestamp: '2026-11-27T21:36:46.000Z',
      data: { content: 'Second completion.' }
    })
    const decode = createCopilotTranscriptDecoder('reverse')
    const emitted = [completeB, completeA, assistant]
      .map((entry, i) => decode(entry, `line-${i}`))
      .filter((entry) => entry !== null)
    const flushed = decode('', 'line-flush')
    if (flushed) {
      emitted.push(flushed)
    }
    expect(emitted.map((entry) => entry.id)).toEqual(['line-0:tc-b', 'line-2:a-1'])
  })

  it('a completion appended after a reverse snapshot does not duplicate the snapshot answer', () => {
    const user = line({
      type: 'user.message',
      id: 'u-1',
      timestamp: '2026-11-27T21:36:45.000Z',
      data: { content: 'Fix the build' }
    })
    const assistant = line({
      type: 'assistant.message',
      id: 'a-1',
      timestamp: '2026-11-27T21:36:46.000Z',
      data: { content: 'Build fixed by pinning the dependency.' }
    })
    const complete = line({
      type: 'session.task_complete',
      id: 'tc-1',
      timestamp: '2026-11-27T21:36:48.000Z',
      data: { summary: 'Build fixed by pinning the dependency.' }
    })
    // Watcher composition: reverse snapshot scan, then a forward append decoder primed from it.
    const snapshotDecode = createCopilotTranscriptDecoder('reverse')
    const scanned = [assistant, user]
      .map((entry, i) => snapshotDecode(entry, `line-${i}`))
      .filter((entry) => entry !== null)
    const flushed = snapshotDecode('', 'line-flush')
    if (flushed) {
      scanned.push(flushed)
    }
    const appendDecode = createCopilotTranscriptDecoder()
    appendDecode.primeFromSnapshot(scanned.toReversed())
    expect(appendDecode(complete, 'line-2')).toBeNull()
  })

  it('resetting a primed decoder before a reverse rescan retains the answer', () => {
    const user = line({
      type: 'user.message',
      id: 'u-1',
      timestamp: '2026-11-27T21:36:45.000Z',
      data: { content: 'Fix the build' }
    })
    const assistant = line({
      type: 'assistant.message',
      id: 'a-1',
      timestamp: '2026-11-27T21:36:46.000Z',
      data: { content: 'Build fixed by pinning the dependency.' }
    })
    const complete = line({
      type: 'session.task_complete',
      id: 'tc-1',
      timestamp: '2026-11-27T21:36:48.000Z',
      data: { summary: 'Build fixed by pinning the dependency.' }
    })
    // Replacement rescan reuses the primed forward decoder: without a reset, the primed
    // assistant text suppresses the completion and the completion suppresses the assistant.
    const decode = createCopilotTranscriptDecoder()
    decode.primeFromSnapshot([decodeCopilotTranscriptLine(assistant, 'line-p')!])
    decode.resetState()
    const rescanned = [complete, assistant, user]
      .map((entry, i) => decode(entry, `line-${i}`))
      .filter((entry) => entry !== null)
    const flushed = decode('', 'line-flush')
    if (flushed) {
      rescanned.push(flushed)
    }
    expect(rescanned.map((entry) => entry.id)).toEqual(['line-0:tc-1', 'line-2:u-1'])
  })

  it('a reverse summary-only completion surfaces when the scan flushes at its end', () => {
    const user = line({
      type: 'user.message',
      id: 'u-1',
      timestamp: '2026-11-27T21:36:45.000Z',
      data: { content: 'Fix the build' }
    })
    const complete = line({
      type: 'session.task_complete',
      id: 'tc-1',
      timestamp: '2026-11-27T21:36:48.000Z',
      data: { summary: 'Build fixed by pinning the dependency.' }
    })
    const decode = createCopilotTranscriptDecoder('reverse')
    expect(decode(complete, 'line-0')).toBeNull()
    expect(decode(user, 'line-1')?.id).toBe('line-0:tc-1')
    expect(decode('', 'line-flush')?.id).toBe('line-1:u-1')
    expect(decode('', 'line-flush-2')).toBeNull()
  })

  it('in a reverse scan suppresses only the nearest assistant, keeping earlier ones', () => {
    const user = line({
      type: 'user.message',
      id: 'u-1',
      timestamp: '2026-11-27T21:36:45.000Z',
      data: { content: 'Fix the build' }
    })
    const earlier = line({
      type: 'assistant.message',
      id: 'a-1',
      timestamp: '2026-11-27T21:36:46.000Z',
      data: { content: 'Looking into it.' }
    })
    const nearest = line({
      type: 'assistant.message',
      id: 'a-2',
      timestamp: '2026-11-27T21:36:47.000Z',
      data: { content: 'Build fixed by pinning the dependency.' }
    })
    const complete = line({
      type: 'session.task_complete',
      id: 'tc-1',
      timestamp: '2026-11-27T21:36:48.000Z',
      data: { summary: 'Looking into it.' }
    })
    const decode = createCopilotTranscriptDecoder('reverse')
    // Reverse scan: completion first, then nearest assistant, then the earlier one. The summary
    // repeats the earlier text, not the nearest assistant's, so nothing is suppressed.
    const reverse = [complete, nearest, earlier, user]
      .map((entry, i) => decode(entry, `line-${i}`))
      .filter((entry) => entry !== null)
    const flushed = decode('', 'line-flush')
    if (flushed) {
      reverse.push(flushed)
    }
    expect(reverse.map((entry) => entry.id)).toEqual([
      'line-0:tc-1',
      'line-1:a-2',
      'line-2:a-1',
      'line-3:u-1'
    ])

    const forward = createCopilotTranscriptDecoder()
    forward.primeFromSnapshot([decodeCopilotTranscriptLine(earlier, 'line-p')!])
    expect(forward(complete, 'line-4')).toBeNull()
    forward.primeFromSnapshot([])
    expect(forward(complete, 'line-5')?.id).toBe('line-5:tc-1')
  })
})

describe('COPILOT_TRANSCRIPT_IMPORT', () => {
  it('resolves session-state/<id>/events.jsonl, blocks traversal and symlink escape, and enforces workspace identity', async () => {
    const accountHomePath = await makeTempDir('orca-copilot-import-home-')
    const workspaceCwd = await makeTempDir('orca-copilot-import-ws-')
    const otherCwd = await makeTempDir('orca-copilot-import-other-')
    const outsideDir = await makeTempDir('orca-copilot-outside-')
    const sessionId = '2266bfff-6210-4db3-a339-383716b5239b'
    const store = COPILOT_TRANSCRIPT_IMPORT.conversationStore({
      accountHome: { variable: 'COPILOT_HOME', path: accountHomePath },
      launchEnv: {}
    })
    expect(store).toBe(join(accountHomePath, 'session-state'))
    if (!store) {
      throw new Error('Expected Copilot conversation store')
    }
    const sessionDir = join(store, sessionId)
    const eventsPath = join(sessionDir, 'events.jsonl')
    await mkdir(sessionDir, { recursive: true })
    const transcriptBody = `${[
      JSON.stringify({
        type: 'session.start',
        data: { sessionId, context: { cwd: workspaceCwd } }
      }),
      JSON.stringify({
        type: 'user.message',
        id: 'u-1',
        timestamp: '2026-11-27T21:36:45.000Z',
        data: { content: 'Say hi' }
      }),
      JSON.stringify({
        type: 'assistant.message',
        id: 'a-1',
        timestamp: '2026-11-27T21:36:46.000Z',
        data: { content: 'Hi!' }
      })
    ].join('\n')}\n`
    await writeFile(eventsPath, transcriptBody)

    const escapedFile = join(outsideDir, 'events.jsonl')
    await writeFile(escapedFile, transcriptBody)
    const symlinkSessionId = '3366bfff-6210-4db3-a339-383716b5239b'
    await symlink(outsideDir, join(store, symlinkSessionId))

    expect(
      await COPILOT_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId: sessionId,
        store,
        launchEnv: {},
        workspaceCwd
      })
    ).toBe(eventsPath)
    expect(
      await COPILOT_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId: '../outside',
        store,
        launchEnv: {},
        workspaceCwd
      })
    ).toBeNull()
    expect(await resolveSessionFilePath('copilot', sessionId, { copilotSessionsDir: store })).toBe(
      eventsPath
    )
    expect(
      await resolveSessionFilePath('copilot', symlinkSessionId, { copilotSessionsDir: store })
    ).toBeNull()

    const imported = await prepareLegacyTranscriptImport({
      agent: 'copilot',
      sessionId,
      options: {
        filePath: eventsPath,
        source: { providerSessionId: sessionId, workspaceCwd, conversationStore: store }
      }
    })
    expect(imported.ok).toBe(true)
    if (imported.ok) {
      expect(imported.items).toHaveLength(2)
    }

    const wrongFolder = await prepareLegacyTranscriptImport({
      agent: 'copilot',
      sessionId,
      options: {
        filePath: eventsPath,
        source: { providerSessionId: sessionId, workspaceCwd: otherCwd, conversationStore: store }
      }
    })
    expect(wrongFolder.ok).toBe(false)
  })
})
