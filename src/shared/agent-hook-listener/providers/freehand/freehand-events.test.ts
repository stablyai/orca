import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { recognizeAgentProcessFromCommandLine } from '../../../agent-status/process/agent-process-recognition'
import { createHookListenerState } from '../../listener-state'
import { normalizeProviderEvent } from '../../provider-dispatch'
import { normalizeFreehandEvent } from './freehand-events'
import {
  isSafeFreehandSessionId,
  readFreehandSessionTurnSnapshot,
  stripFreehandContextBlock
} from './freehand-session-files'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('Freehand hook session safety and normalization', () => {
  it('rejects path-traversal session IDs and accepts timestamp-hex session IDs', () => {
    expect(isSafeFreehandSessionId('20261203-130259-972b6d')).toBe(true)
    expect(isSafeFreehandSessionId('../etc/passwd')).toBe(false)
    expect(isSafeFreehandSessionId('a/b')).toBe(false)
    expect(isSafeFreehandSessionId('a\\b')).toBe(false)
    expect(isSafeFreehandSessionId('..')).toBe(false)
    expect(isSafeFreehandSessionId('.')).toBe(false)
    expect(isSafeFreehandSessionId('')).toBe(false)
  })

  it('strips only a leading Freehand context preamble', () => {
    expect(
      stripFreehandContextBlock(
        '<context>\n<environment>cwd: /tmp</environment>\n</context>\n\nFix tests'
      )
    ).toBe('Fix tests')
    expect(stripFreehandContextBlock('Explain </context> tag')).toBe('Explain </context> tag')
  })

  it('normalizes on_session_start, pre_bash, post_bash, and post_turn with session context', () => {
    const freehandHome = makeTempDir('orca-fh-hooks-')
    const sessionId = '20261203-130259-972b6d'
    const sessionDir = join(freehandHome, 'sessions', sessionId)
    mkdirSync(join(sessionDir, 'log'), { recursive: true })
    writeFileSync(join(sessionDir, 'config.json'), JSON.stringify({ model: 'gpt-6.1-sol' }))
    writeFileSync(
      join(sessionDir, 'messages.json'),
      JSON.stringify([{ items: 0, text: 'Run unit tests', time: 1796274185 }])
    )
    writeFileSync(
      join(sessionDir, 'log', 'journal.jsonl'),
      `${[
        JSON.stringify({
          kind: 'user',
          text: '<context>env</context>\n\nRun unit tests',
          ts: 1796274185
        }),
        JSON.stringify({ kind: 'assistant', text: 'All 12 tests passed.', ts: 1796274195 })
      ].join('\n')}\n`
    )

    const snapshot = readFreehandSessionTurnSnapshot(
      { session: sessionId },
      { includeLastAssistantMessage: true, env: { FREEHAND_HOME: freehandHome } }
    )
    expect(snapshot.prompt?.text).toBe('Run unit tests')
    expect(snapshot.model).toBe('gpt-6.1-sol')
    expect(snapshot.lastAssistantMessage).toBe('All 12 tests passed.')

    const state = createHookListenerState()
    const paneKey = 'tab-1:leaf-1'
    expect(
      normalizeFreehandEvent(state, 'on_session_start', '', paneKey, { session: sessionId })
    ).toBeNull()

    const preBash = normalizeFreehandEvent(
      state,
      'pre_bash',
      snapshot.prompt?.text ?? '',
      paneKey,
      { session: sessionId, command: 'pnpm test' },
      snapshot
    )
    expect(preBash).toMatchObject({
      state: 'working',
      agentType: 'freehand',
      model: 'gpt-6.1-sol',
      toolName: 'bash',
      toolInput: 'pnpm test',
      prompt: 'Run unit tests'
    })

    const postTurn = normalizeFreehandEvent(
      state,
      'post_turn',
      snapshot.prompt?.text ?? '',
      paneKey,
      { session: sessionId, status: 'replied' },
      snapshot
    )
    expect(postTurn).toMatchObject({
      state: 'done',
      agentType: 'freehand',
      lastAssistantMessage: 'All 12 tests passed.'
    })

    // A later turn without bash must clear the previous turn's cached bash tool.
    const secondTurnDone = normalizeFreehandEvent(
      state,
      'post_turn',
      'Explain the error',
      paneKey,
      { session: sessionId, status: 'replied' },
      {
        prompt: { interactionKey: 'freehand-turn-2' },
        model: 'gpt-6.1-sol',
        lastAssistantMessage: 'No command needed.'
      }
    )
    expect(secondTurnDone?.toolName).toBeUndefined()
    expect(secondTurnDone?.toolInput).toBeUndefined()
    expect(secondTurnDone?.lastAssistantMessage).toBe('No command needed.')

    // provider-dispatch must preserve replyCandidate on post_turn instead of clearing it in resolveToolState.
    const prevFreehandHome = process.env.FREEHAND_HOME
    process.env.FREEHAND_HOME = freehandHome
    try {
      const dispatched = normalizeProviderEvent({
        state,
        source: 'freehand',
        eventName: 'post_turn',
        promptText: '',
        paneKey,
        hookPayload: { event: 'post_turn', session: sessionId, status: 'replied' },
        envelope: {},
        extractedPrompt: { text: '', source: null }
      })
      expect(dispatched.replyCandidate).toBe('All 12 tests passed.')

      // Failed post_turn must not offer the prior turn's assistant text as replyCandidate.
      const failedDispatched = normalizeProviderEvent({
        state,
        source: 'freehand',
        eventName: 'post_turn',
        promptText: '',
        paneKey,
        hookPayload: { event: 'post_turn', session: sessionId, status: 'context_full' },
        envelope: {},
        extractedPrompt: { text: '', source: null }
      })
      expect(failedDispatched.replyCandidate).toBeUndefined()
      expect(failedDispatched.payload?.lastAssistantMessage).toBe(
        'Turn ended with status: context_full'
      )
    } finally {
      if (prevFreehandHome === undefined) {
        delete process.env.FREEHAND_HOME
      } else {
        process.env.FREEHAND_HOME = prevFreehandHome
      }
    }

    const failedTurn = normalizeFreehandEvent(
      state,
      'post_turn',
      snapshot.prompt?.text ?? '',
      paneKey,
      { session: sessionId, status: 'context_full' },
      snapshot
    )
    expect(failedTurn?.lastAssistantMessage).toBe('Turn ended with status: context_full')
  })

  it('recognizes interactive Freehand processes and excludes headless/subcommand runs', () => {
    expect(recognizeAgentProcessFromCommandLine('freehand')?.agent).toBe('freehand')
    expect(
      recognizeAgentProcessFromCommandLine(
        '/Users/me/.local/share/uv/tools/freehand-ai/bin/python /Users/me/.local/bin/freehand --model gpt-6.1-sol'
      )?.agent
    ).toBe('freehand')
    expect(recognizeAgentProcessFromCommandLine('python3 -m freehand --resume abc123')?.agent).toBe(
      'freehand'
    )
    expect(recognizeAgentProcessFromCommandLine('freehand -p "summarize diff"')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand --print -')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand status')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand web --port 8123')).toBeNull()
    expect(
      recognizeAgentProcessFromCommandLine('python3 /Users/me/.local/bin/freehand -p "task"')
    ).toBeNull()
  })
})
