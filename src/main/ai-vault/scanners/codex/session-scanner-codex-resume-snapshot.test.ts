import { appendFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  NO_TRANSCRIPT_MESSAGES,
  registerTranscriptConsumer,
  type TranscriptMessage
} from '../../transcripts/session-transcript-consumers'
import {
  readResumableTranscript,
  type ResumableTranscriptRead
} from '../../transcripts/session-transcript-reader'
import {
  createSnapshottableCodexResumeState,
  restoreCodexSessionResumeState
} from './session-scanner-codex-resume-restore'

const FILE = {
  path: '/codex/sessions/rollout-2026-12-08T10-00-00-019f0000-1111-7222-8333-444444444444.jsonl',
  mtimeMs: 1,
  modifiedAt: '2026-12-08T10:00:00.000Z'
}

function foldedSnapshot(): unknown {
  const state = createSnapshottableCodexResumeState(FILE, null)
  state.consumeLine(
    JSON.stringify({
      timestamp: '2026-12-08T10:00:00.000Z',
      type: 'session_meta',
      payload: { id: 'session-1', cwd: '/repo' }
    })
  )
  return state.snapshot?.()
}

function imageResponse(
  text = '[Image #1] describe this',
  openTag = '<image name=[Image #1]>'
): string {
  return JSON.stringify({
    timestamp: '2026-12-08T10:00:01Z',
    type: 'response_item',
    payload: {
      type: 'message',
      role: 'user',
      content: [
        { type: 'input_text', text: openTag },
        { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' },
        { type: 'input_text', text: '</image>' },
        { type: 'input_text', text }
      ]
    }
  })
}

function userEvent(message: string, localImages: string[] = []): string {
  return JSON.stringify({
    timestamp: '2026-12-08T10:00:02Z',
    type: 'event_msg',
    payload: { type: 'user_message', message, images: [], local_images: localImages }
  })
}

function textResponse(role: 'user' | 'assistant', text: string): string {
  const content = [{ type: role === 'user' ? 'input_text' : 'output_text', text }]
  return JSON.stringify({ type: 'response_item', payload: { type: 'message', role, content } })
}

function agentEvent(message: string): string {
  return JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message } })
}

describe('Codex resume snapshots', () => {
  it('publishes each complete image prompt once across reads, even when repeated', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-image-'))
    const path = join(root, basename(FILE.path))
    const messages: TranscriptMessage[] = []
    const unregister = registerTranscriptConsumer({
      beginRead: () => ({ message: (message) => messages.push(message), finish: () => {} })
    })
    let resume: ResumableTranscriptRead['resume'] = null
    async function append(chunk: string) {
      await appendFile(path, chunk)
      const info = await stat(path)
      const file = {
        path,
        sizeBytes: info.size,
        mtimeMs: info.mtimeMs,
        modifiedAt: info.mtime.toISOString()
      }
      const result = await readResumableTranscript({
        candidate: { agent: 'codex', file, codexHome: null },
        platform: 'linux',
        resume,
        stateFactory: (channel) => createSnapshottableCodexResumeState(file, null, channel)
      })
      resume = result.resume
      return result.session
    }
    const event = userEvent('[Image #1] describe this', ['/tmp/shot one.png'])
    const prompt = {
      role: 'user',
      text: '[Image #1] describe this',
      timestamp: '2026-12-08T10:00:01.000Z'
    }
    try {
      await append(imageResponse())
      expect(messages).toEqual([])
      expect(await append('\n')).toMatchObject({
        messageCount: 1,
        previewMessages: [prompt]
      })
      expect(messages).toEqual([prompt])
      expect(await append(`${event}\n`)).toMatchObject({
        messageCount: 1,
        previewMessages: [prompt]
      })
      expect(messages).toEqual([prompt])
      expect(await append(`${imageResponse()}\n${event}\n`)).toMatchObject({
        title: '[Image #1] describe this',
        messageCount: 2,
        previewMessages: [prompt, prompt]
      })
      expect(messages).toEqual([prompt, prompt])
    } finally {
      unregister()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('skips both legacy text event copies across scanner restarts', async () => {
    const messages: TranscriptMessage[] = []
    const sink = { active: true, push: (message: TranscriptMessage) => messages.push(message) }
    let state = createSnapshottableCodexResumeState(FILE, null, sink)
    function restart() {
      const snapshot = JSON.parse(JSON.stringify(state.snapshot?.()))
      const restored = restoreCodexSessionResumeState(FILE, null, sink, snapshot)
      if (!restored) {
        throw new Error('Could not resume between message copies')
      }
      state = restored
    }
    state.consumeLine(textResponse('user', 'question'))
    restart()
    state.consumeLine(userEvent('question'))
    state.consumeLine(textResponse('assistant', 'answer'))
    restart()
    state.consumeLine(agentEvent('answer'))
    const expected = [
      { role: 'user', text: 'question' },
      { role: 'assistant', text: 'answer' }
    ]
    expect(await state.finalize('linux')).toMatchObject({
      messageCount: 2,
      lastUserPrompt: 'question',
      previewMessages: expected
    })
    expect(messages).toMatchObject(expected)
  })

  it('keeps an image-only prompt and the reply when their events arrive first', async () => {
    const messages: TranscriptMessage[] = []
    const state = createSnapshottableCodexResumeState(FILE, null, {
      active: true,
      push: (message) => messages.push(message)
    })
    state.consumeLine(userEvent(' ', ['one.png']))
    state.consumeLine(imageResponse(' ', '<image>'))
    state.consumeLine(agentEvent('a cat'))
    state.consumeLine(textResponse('assistant', 'a cat'))
    const expected = [
      { role: 'user', text: '[Image #1]' },
      { role: 'assistant', text: 'a cat' }
    ]
    expect(await state.finalize('linux')).toMatchObject({
      messageCount: 2,
      previewMessages: expected
    })
    expect(messages).toMatchObject(expected)
  })

  it.each([
    { message: '[Image #1] different prompt', paths: ['one.png'] },
    { message: '[Image #1] describe this', paths: ['one.png', 'two.png'] }
  ])(
    'keeps both records when the image event differs ($message, $paths)',
    async ({ message, paths }) => {
      const messages: TranscriptMessage[] = []
      const state = createSnapshottableCodexResumeState(FILE, null, {
        active: true,
        push: (message) => messages.push(message)
      })
      state.consumeLine(imageResponse())
      expect(messages).toEqual([
        { role: 'user', text: '[Image #1] describe this', timestamp: '2026-12-08T10:00:01.000Z' }
      ])
      state.consumeLine(userEvent(message, paths))
      expect(await state.finalize('linux')).toMatchObject({
        messageCount: 2,
        previewMessages: [
          { role: 'user', text: '[Image #1] describe this' },
          { role: 'user', text: message }
        ]
      })
      expect(messages).toEqual([
        { role: 'user', text: '[Image #1] describe this', timestamp: '2026-12-08T10:00:01.000Z' },
        { role: 'user', text: message, timestamp: '2026-12-08T10:00:02.000Z' }
      ])
    }
  )

  it('round-trips through JSON into an equivalent fold', () => {
    const snapshot = JSON.parse(JSON.stringify(foldedSnapshot()))
    const restored = restoreCodexSessionResumeState(FILE, null, NO_TRANSCRIPT_MESSAGES, snapshot)
    expect(restored?.snapshot?.()).toEqual(snapshot)
  })

  it('follows a resume into another folder before the next turn, ignoring copied parent settings', () => {
    const restored = restoreCodexSessionResumeState(
      FILE,
      null,
      NO_TRANSCRIPT_MESSAGES,
      foldedSnapshot()
    )
    function resume(threadId: string, cwd: string): void {
      const record = {
        timestamp: '2026-12-08T10:01:00.000Z',
        type: 'event_msg',
        payload: {
          type: 'thread_settings_applied',
          thread_id: threadId,
          thread_settings: { instructions: 'x'.repeat(2048), cwd }
        }
      }
      restored?.consumeLineBytes?.(Buffer.from(JSON.stringify(record)))
    }
    resume('session-1', '/moved')
    resume('parent', '/old')
    expect(restored?.identity?.()?.cwd).toBe('/moved')
  })

  it('treats snapshots from another file, version or shape as a miss', () => {
    const snapshot = JSON.parse(JSON.stringify(foldedSnapshot()))
    const restore = (value: unknown, file = FILE) =>
      restoreCodexSessionResumeState(file, null, NO_TRANSCRIPT_MESSAGES, value)
    expect(restore(snapshot, { ...FILE, path: '/other.jsonl' })).toBeNull()
    expect(restore({ ...snapshot, v: 999 })).toBeNull()
    expect(restore({ ...snapshot, inInitialContext: undefined })).toBeNull()
    expect(
      restore({ ...snapshot, accumulator: { ...snapshot.accumulator, messageCount: '3' } })
    ).toBeNull()
    expect(restore({ ...snapshot, previousTotals: { inputTokens: 1 } })).toBeNull()
    expect(restore('not a snapshot')).toBeNull()
  })
})
