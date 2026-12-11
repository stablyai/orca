import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeJsonlFile } from '../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import { qoderProjectsHostDirs } from '../ai-vault/discovery/session-scanner-roots'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import {
  canReadWorkerTranscript,
  readWorkerTranscript
} from '../runtime/orchestration/workers/transcripts/worker-transcript-read'
import { readNativeChatTranscript } from '../native-chat/transcript-reader'
import { nativeChatLineDecoderForAgent } from '../native-chat/transcript-decoding/transcript-line-decoder-for-agent'
import { decodeClaudeTranscriptLine } from '../native-chat/transcript-decoding/transcript-line-decoders-claude'
import {
  nativeChatRequiresLocalTranscript,
  resolveNativeChatTranscriptAgent
} from '../../shared/native-chat/native-chat-agent-support'
import { SESSION_FILE_ID_LAYOUTS } from '../native-chat/transcript-discovery/session-file-id-layouts'
import { isInterruptedStatusMessage } from '../../shared/native-chat/native-chat-types'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function conversation(sessionId: string, cwd: string) {
  return [
    {
      type: 'user',
      uuid: 'prompt-id',
      sessionId,
      cwd,
      timestamp: '2026-12-08T08:00:00.000Z',
      message: { role: 'user', content: [{ type: 'text', text: 'Say hi' }] }
    },
    {
      type: 'assistant',
      uuid: 'thinking-id',
      parentUuid: 'prompt-id',
      sessionId,
      cwd,
      timestamp: '2026-12-08T08:00:01.000Z',
      message: {
        role: 'assistant',
        stop_reason: null,
        content: [{ type: 'thinking', thinking: 'The user wants a greeting.' }]
      }
    },
    {
      type: 'assistant',
      uuid: 'reply-id',
      parentUuid: 'thinking-id',
      sessionId,
      cwd,
      timestamp: '2026-12-08T08:00:02.000Z',
      message: {
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: 'Hi!' }]
      }
    },
    {
      type: 'user',
      uuid: 'interrupt-id',
      parentUuid: 'reply-id',
      sessionId,
      cwd,
      timestamp: '2026-12-08T08:00:03.000Z',
      message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }
    }
  ]
}

describe('Qoder transcript lookup', () => {
  it('never falls back to Claude roots for a Qoder id and honors the pinned projects root', async () => {
    const root = await makeTempDir('orca-qoder-resolve-')
    const qoderStore = join(root, 'qoder', 'projects')
    const claudeStore = join(root, 'claude', 'projects')
    await writeJsonlFile(
      join(claudeStore, 'bucket', 'shared-id.jsonl'),
      conversation('shared-id', root)
    )
    await writeJsonlFile(join(qoderStore, 'bucket', 'own-id.jsonl'), conversation('own-id', root))

    expect(
      await resolveSessionFilePath('qoder', 'shared-id', {
        qoderProjectsDir: qoderStore,
        claudeProjectsDir: claudeStore
      })
    ).toBeNull()
    expect(await resolveSessionFilePath('qoder', 'own-id', { qoderProjectsDir: qoderStore })).toBe(
      join(qoderStore, 'bucket', 'own-id.jsonl')
    )
    expect(
      await resolveSessionFilePath('claude', 'shared-id', { claudeProjectsDir: claudeStore })
    ).toBe(join(claudeStore, 'bucket', 'shared-id.jsonl'))
  })

  it('reads QODER_CONFIG_DIR first and the default home second, never Claude', () => {
    vi.stubEnv('QODER_CONFIG_DIR', join(tmpdir(), 'orca-qoder-config'))
    expect(qoderProjectsHostDirs()).toEqual([
      join(tmpdir(), 'orca-qoder-config', 'projects'),
      join(homedir(), '.qoder', 'projects')
    ])
  })
})

describe('Qoder transcript decoding', () => {
  it('renders thinking as reasoning and the bare interrupt notice as the interrupted status row', async () => {
    const root = await makeTempDir('orca-qoder-read-')
    const store = join(root, 'projects')
    const file = join(store, 'bucket', 'read-session.jsonl')
    await writeJsonlFile(file, conversation('read-session', root))

    const result = await readNativeChatTranscript('qoder', 'read-session', {
      qoderProjectsDir: store
    })
    if (!('messages' in result)) {
      throw new Error(result.error)
    }
    expect(result.messages.map((message) => [message.id, message.role])).toEqual([
      ['prompt-id', 'user'],
      ['thinking-id', 'reasoning'],
      ['reply-id', 'assistant'],
      ['interrupt-id', 'system']
    ])
    expect(isInterruptedStatusMessage(result.messages[3]!)).toBe(true)
  })

  it('lets worker-read and agent read open a Qoder transcript by its saved path', async () => {
    const root = await makeTempDir('orca-qoder-worker-read-')
    const file = join(root, 'projects', 'bucket', 'worker-session.jsonl')
    await writeJsonlFile(file, conversation('worker-session', root))

    expect(canReadWorkerTranscript('qoder')).toBe(true)
    const read = await readWorkerTranscript({
      agent: 'qoder',
      sessionId: 'worker-session',
      transcriptPath: file
    })
    if (!read.ok) {
      throw new Error(read.reason)
    }
    expect(read.messages.map((message) => message.role)).toContain('assistant')
    expect(read.messages.some((message) => message.id === 'reply-id')).toBe(true)
  })

  it('keeps ordinary Claude rows and the Claude decoder untouched', () => {
    const notice = JSON.stringify(conversation('claude-session', '/repo')[3])
    const qoder = nativeChatLineDecoderForAgent('qoder')?.(notice, 'fallback')
    const claude = decodeClaudeTranscriptLine(notice, 'fallback')
    expect(qoder && isInterruptedStatusMessage(qoder)).toBe(true)
    expect(claude?.role).toBe('user')
    const quoted = JSON.stringify({
      ...conversation('s', '/repo')[0],
      message: { role: 'user', content: 'please explain [Request interrupted by user]' }
    })
    expect(nativeChatLineDecoderForAgent('qoder')?.(quoted, 'fallback')?.role).toBe('user')
  })
})

describe('Qoder transcript agent', () => {
  it('is its own transcript agent, local-only, and leaves Qoder CN and the mirror list alone', () => {
    expect(resolveNativeChatTranscriptAgent('qoder')).toBe('qoder')
    expect(nativeChatRequiresLocalTranscript('qoder')).toBe(true)
    expect(resolveNativeChatTranscriptAgent('qoder-cn')).toBeNull()
    expect(
      SESSION_FILE_ID_LAYOUTS.qoder.fileMatchesId('C:\\h\\.qoder\\projects\\b\\abc.jsonl', 'abc')
    ).toBe(true)
  })
})
