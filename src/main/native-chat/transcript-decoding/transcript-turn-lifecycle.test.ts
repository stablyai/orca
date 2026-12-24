import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { mergeNativeChatLiveSession } from '../../../shared/native-chat/transcript/streaming/native-chat-live-status'
import { readNativeChatTranscriptTail } from '../transcript-tail-reader'
import { nativeChatTurnLifecycleDecoderForAgent } from './transcript-turn-lifecycle'

const START = Date.UTC(2026, 11, 8, 10)

function at(offsetMs: number): string {
  return new Date(START + offsetMs).toISOString()
}

function assistantRow(uuid: string, offsetMs: number, message: Record<string, unknown>) {
  return {
    type: 'assistant',
    uuid,
    timestamp: at(offsetMs),
    message: { id: `msg-${uuid}`, role: 'assistant', ...message }
  }
}

const prompt = {
  type: 'user',
  uuid: 'prompt-1',
  timestamp: at(0),
  message: { role: 'user', content: 'Run a Bash command from one script, then sleep in another' }
}

function replCall(uuid: string, toolUseId: string, offsetMs: number) {
  return assistantRow(uuid, offsetMs, {
    model: 'claude-opus-5-5',
    stop_reason: 'tool_use',
    content: [{ type: 'tool_use', id: toolUseId, name: 'REPL', input: { code: 'await bash()' } }]
  })
}

// Code Mode records each tool call made inside a REPL script as a display-only virtual row.
const virtualToolUse = {
  ...assistantRow('virtual-1', 2_000, {
    model: '<synthetic>',
    stop_reason: 'stop_sequence',
    stop_sequence: '',
    content: [{ type: 'tool_use', id: 'repl_tool_1', name: 'Bash', input: { command: 'ls' } }]
  }),
  isVirtual: true
}

const virtualToolResult = {
  type: 'user',
  uuid: 'virtual-result-1',
  isVirtual: true,
  timestamp: at(2_100),
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'repl_tool_1', content: 'README.md' }]
  }
}

const replResult = {
  type: 'user',
  uuid: 'repl-result-1',
  timestamp: at(2_300),
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'Script finished' }]
  }
}

const finalReply = assistantRow('reply-1', 9_000, {
  model: 'claude-opus-5-5',
  stop_reason: 'end_turn',
  content: [{ type: 'text', text: 'Both scripts finished.' }]
})

describe('decodeClaudeTurnLifecycle with Code Mode', () => {
  let dir: string | undefined

  afterEach(async () => {
    if (dir) {
      await rm(dir, { recursive: true, force: true })
      dir = undefined
    }
  })

  async function readLiveStatus(rows: object[]) {
    dir ??= await mkdtemp(join(tmpdir(), 'orca-code-mode-lifecycle-'))
    const filePath = join(dir, 'session.jsonl')
    await writeFile(filePath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
    const tail = await readNativeChatTranscriptTail({
      filePath,
      agent: 'claude',
      sessionId: 'session-1',
      limit: 50
    })
    if ('error' in tail) {
      throw new Error(tail.error)
    }
    const { status } = mergeNativeChatLiveSession({
      messages: tail.messages,
      transcriptLifecycle: tail.lifecycle,
      sessionId: 'session-1',
      agent: 'claude',
      hookState: 'working',
      stateStartedAt: START
    })
    return { lifecycle: tail.lifecycle, status }
  }

  it('keeps the turn working across virtual tool rows until the real reply', async () => {
    const midTurn = [
      prompt,
      replCall('repl-1', 'toolu_1', 1_000),
      virtualToolUse,
      virtualToolResult,
      replResult,
      replCall('repl-2', 'toolu_2', 3_000)
    ]
    expect(await readLiveStatus(midTurn)).toEqual({
      lifecycle: { state: 'working', turnId: 'prompt-1', timestamp: START },
      status: 'working'
    })
    expect(await readLiveStatus([...midTurn, finalReply])).toEqual({
      lifecycle: { state: 'completed', turnId: 'reply-1', timestamp: START + 9_000 },
      status: 'ready'
    })
  })
})

it('starts a turn for a prompt after a system reminder but not for a ! command', () => {
  const state = (text: string) =>
    nativeChatTurnLifecycleDecoderForAgent('claude')?.(
      JSON.stringify({
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: `<system-reminder>\nx\n</system-reminder>\n${text}` }
      }),
      'fallback'
    )?.state
  expect(state('31-40')).toBe('working')
  expect(state('<bash-input>pwd</bash-input>')).toBeUndefined()
})
