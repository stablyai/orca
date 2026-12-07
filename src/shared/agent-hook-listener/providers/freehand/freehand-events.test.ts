import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkAgentLaunchModelPreferences } from '../../../agent-launch/choices/agent-launch-model-preferences'
import { resolveAgentSessionOptionLaunch } from '../../../agent-session/options/launch/agent-session-option-launch'
import { recognizeAgentProcessFromCommandLine } from '../../../agent-status/process/agent-process-recognition'
import { createHookListenerState } from '../../listener-state'
import { normalizeProviderEvent } from '../../provider-dispatch'
import { normalizeFreehandEvent } from './freehand-events'
import {
  FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES,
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
    expect(recognizeAgentProcessFromCommandLine('freehand acp')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand --model gpt-6.1-sol acp')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('python3 -m freehand acp')).toBeNull()
    expect(
      recognizeAgentProcessFromCommandLine('python3 /Users/me/.local/bin/freehand -p "task"')
    ).toBeNull()
  })

  it('stops assistant lookup at the latest non-context user entry, including empty replies and multi-chunk scans', () => {
    const freehandHome = makeTempDir('orca-fh-assistant-boundary-')
    const prevFreehandHome = process.env.FREEHAND_HOME
    process.env.FREEHAND_HOME = freehandHome
    try {
      // (a) Current turn has no assistant entry yet while the previous turn had one.
      const noReplyId = '20261208-100000-aa0001'
      const noReplyDir = join(freehandHome, 'sessions', noReplyId)
      mkdirSync(join(noReplyDir, 'log'), { recursive: true })
      writeFileSync(
        join(noReplyDir, 'log', 'journal.jsonl'),
        `${[
          JSON.stringify({ kind: 'user', text: 'First question', ts: 1 }),
          JSON.stringify({ kind: 'assistant', text: 'First answer', ts: 2 }),
          JSON.stringify({ kind: 'user', text: 'Second question', ts: 3 })
        ].join('\n')}\n`
      )
      const noReplySnapshot = readFreehandSessionTurnSnapshot(
        { session: noReplyId },
        { includeLastAssistantMessage: true, env: { FREEHAND_HOME: freehandHome } }
      )
      expect(noReplySnapshot.prompt?.text).toBe('Second question')
      expect(noReplySnapshot.lastAssistantMessage).toBeUndefined()

      const state = createHookListenerState()
      const noReplyDispatched = normalizeProviderEvent({
        state,
        source: 'freehand',
        eventName: 'post_turn',
        promptText: '',
        paneKey: 'tab-1:leaf-a',
        hookPayload: { event: 'post_turn', session: noReplyId, status: 'replied' },
        envelope: {},
        extractedPrompt: { text: '', source: null }
      })
      expect(noReplyDispatched.replyCandidate).toBeUndefined()
      expect(noReplyDispatched.payload?.lastAssistantMessage).toBeUndefined()

      // (b) Current turn assistant text is empty/whitespace after trimming.
      const emptyReplyId = '20261208-100001-aa0002'
      const emptyReplyDir = join(freehandHome, 'sessions', emptyReplyId)
      mkdirSync(join(emptyReplyDir, 'log'), { recursive: true })
      writeFileSync(
        join(emptyReplyDir, 'log', 'journal.jsonl'),
        `${[
          JSON.stringify({ kind: 'user', text: 'First question', ts: 1 }),
          JSON.stringify({ kind: 'assistant', text: 'First answer', ts: 2 }),
          JSON.stringify({ kind: 'user', text: 'Second question', ts: 3 }),
          JSON.stringify({ kind: 'assistant', text: '   \n\t  ', ts: 4 })
        ].join('\n')}\n`
      )
      const emptyReplySnapshot = readFreehandSessionTurnSnapshot(
        { session: emptyReplyId },
        { includeLastAssistantMessage: true, env: { FREEHAND_HOME: freehandHome } }
      )
      expect(emptyReplySnapshot.lastAssistantMessage).toBeUndefined()
      const emptyReplyDispatched = normalizeProviderEvent({
        state,
        source: 'freehand',
        eventName: 'post_turn',
        promptText: '',
        paneKey: 'tab-1:leaf-b',
        hookPayload: { event: 'post_turn', session: emptyReplyId, status: 'done' },
        envelope: {},
        extractedPrompt: { text: '', source: null }
      })
      expect(emptyReplyDispatched.replyCandidate).toBeUndefined()

      // context_only user entries do not block a valid current-turn assistant reply.
      const ctxOnlyId = '20261208-100002-aa0003'
      const ctxOnlyDir = join(freehandHome, 'sessions', ctxOnlyId)
      mkdirSync(join(ctxOnlyDir, 'log'), { recursive: true })
      writeFileSync(
        join(ctxOnlyDir, 'log', 'journal.jsonl'),
        `${[
          JSON.stringify({ kind: 'user', text: 'Real prompt', ts: 1 }),
          JSON.stringify({ kind: 'assistant', text: 'Current reply', ts: 2 }),
          JSON.stringify({
            kind: 'user',
            text: '<context>note</context>',
            context_only: true,
            ts: 3
          })
        ].join('\n')}\n`
      )
      expect(
        readFreehandSessionTurnSnapshot(
          { session: ctxOnlyId },
          { includeLastAssistantMessage: true, env: { FREEHAND_HOME: freehandHome } }
        ).lastAssistantMessage
      ).toBe('Current reply')

      // (c) Multi-chunk / cross-region backward scan (>64 KiB regions) stopping at current turn user entry.
      const multiChunkId = '20261208-100003-aa0004'
      const multiChunkDir = join(freehandHome, 'sessions', multiChunkId)
      mkdirSync(join(multiChunkDir, 'log'), { recursive: true })
      const padding = JSON.stringify({ kind: 'tool_result', output: 'x'.repeat(2048) })
      const paddingBlock = Array.from({ length: 40 }, () => padding)
      writeFileSync(
        join(multiChunkDir, 'log', 'journal.jsonl'),
        `${[
          JSON.stringify({ kind: 'user', text: 'Older turn', ts: 1 }),
          JSON.stringify({ kind: 'assistant', text: 'Older reply must not leak', ts: 2 }),
          ...paddingBlock,
          JSON.stringify({ kind: 'user', text: 'Current turn across chunks', ts: 3 }),
          ...paddingBlock
        ].join('\n')}\n`
      )
      const multiChunkSnapshot = readFreehandSessionTurnSnapshot(
        { session: multiChunkId },
        { includeLastAssistantMessage: true, env: { FREEHAND_HOME: freehandHome } }
      )
      expect(multiChunkSnapshot.prompt?.text).toBe('Current turn across chunks')
      expect(multiChunkSnapshot.lastAssistantMessage).toBeUndefined()
    } finally {
      if (prevFreehandHome === undefined) {
        delete process.env.FREEHAND_HOME
      } else {
        process.env.FREEHAND_HOME = prevFreehandHome
      }
    }
  })

  it('caches messages.json prompt reads by path/mtime/size, invalidates on stat change, and bounds entries with LRU eviction', () => {
    const freehandHome = makeTempDir('orca-fh-msg-cache-')
    const sessionId = '20261208-101000-cc0001'
    const sessionDir = join(freehandHome, 'sessions', sessionId)
    mkdirSync(sessionDir, { recursive: true })
    const messagesPath = join(sessionDir, 'messages.json')
    const t0 = 1_700_000_000

    writeFileSync(messagesPath, JSON.stringify([{ items: 0, text: 'Prompt version 01', time: 1 }]))
    utimesSync(messagesPath, t0, t0)
    expect(
      readFreehandSessionTurnSnapshot(
        { session: sessionId },
        { env: { FREEHAND_HOME: freehandHome } }
      ).prompt?.text
    ).toBe('Prompt version 01')

    // Overwrite with identical byte length and restore mtime: cache hit must skip re-reading disk.
    writeFileSync(messagesPath, JSON.stringify([{ items: 0, text: 'Prompt version 02', time: 1 }]))
    utimesSync(messagesPath, t0, t0)
    expect(
      readFreehandSessionTurnSnapshot(
        { session: sessionId },
        { env: { FREEHAND_HOME: freehandHome } }
      ).prompt?.text
    ).toBe('Prompt version 01')

    // Advance mtimeMs: cache must invalidate and return updated text.
    utimesSync(messagesPath, t0 + 2, t0 + 2)
    expect(
      readFreehandSessionTurnSnapshot(
        { session: sessionId },
        { env: { FREEHAND_HOME: freehandHome } }
      ).prompt?.text
    ).toBe('Prompt version 02')

    // Change size while keeping mtimeMs identical: cache must invalidate.
    writeFileSync(
      messagesPath,
      JSON.stringify([{ items: 0, text: 'Prompt version 03 with longer size', time: 1 }])
    )
    utimesSync(messagesPath, t0 + 2, t0 + 2)
    expect(
      readFreehandSessionTurnSnapshot(
        { session: sessionId },
        { env: { FREEHAND_HOME: freehandHome } }
      ).prompt?.text
    ).toBe('Prompt version 03 with longer size')

    // Fill cache to capacity, touch slot 0 (making slot 1 the LRU), then insert one extra entry to evict slot 1.
    const evictHome = makeTempDir('orca-fh-msg-evict-')
    const total = FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES + 1
    const makeSlot = (index: number) => {
      const id = `20261208-102000-e${String(index).padStart(4, '0')}`
      const dir = join(evictHome, 'sessions', id)
      mkdirSync(dir, { recursive: true })
      const path = join(dir, 'messages.json')
      return { id, path }
    }
    const slots = Array.from({ length: total }, (_, index) => makeSlot(index))
    for (let index = 0; index < FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES; index += 1) {
      const slot = slots[index]!
      writeFileSync(
        slot.path,
        JSON.stringify([{ items: 0, text: `Initial-${String(index).padStart(4, '0')}`, time: 1 }])
      )
      utimesSync(slot.path, t0, t0)
      expect(
        readFreehandSessionTurnSnapshot({ session: slot.id }, { env: { FREEHAND_HOME: evictHome } })
          .prompt?.text
      ).toBe(`Initial-${String(index).padStart(4, '0')}`)
    }

    // Touch slot 0 so slot 1 becomes the least-recently-used entry.
    readFreehandSessionTurnSnapshot(
      { session: slots[0]!.id },
      { env: { FREEHAND_HOME: evictHome } }
    )

    // Insert one more entry beyond the cap to evict slot 1.
    const overflowSlot = slots[FREEHAND_MESSAGES_PROMPT_CACHE_MAX_ENTRIES]!
    writeFileSync(overflowSlot.path, JSON.stringify([{ items: 0, text: 'Overflow-9999', time: 1 }]))
    utimesSync(overflowSlot.path, t0, t0)
    readFreehandSessionTurnSnapshot(
      { session: overflowSlot.id },
      { env: { FREEHAND_HOME: evictHome } }
    )

    // Overwrite both slot 0 and slot 1 with equal-length text and restored mtime.
    writeFileSync(slots[0]!.path, JSON.stringify([{ items: 0, text: 'Changed-0000', time: 1 }]))
    utimesSync(slots[0]!.path, t0, t0)
    writeFileSync(slots[1]!.path, JSON.stringify([{ items: 0, text: 'Changed-0001', time: 1 }]))
    utimesSync(slots[1]!.path, t0, t0)

    // Slot 0 remained cached (LRU hit); slot 1 was evicted and re-reads disk.
    expect(
      readFreehandSessionTurnSnapshot(
        { session: slots[0]!.id },
        { env: { FREEHAND_HOME: evictHome } }
      ).prompt?.text
    ).toBe('Initial-0000')
    expect(
      readFreehandSessionTurnSnapshot(
        { session: slots[1]!.id },
        { env: { FREEHAND_HOME: evictHome } }
      ).prompt?.text
    ).toBe('Changed-0001')
  })

  it('reads wrapped and bare-list messages.json histories and validates Freehand --effort including none', () => {
    const freehandHome = makeTempDir('orca-fh-msg-shapes-')
    for (const [id, payload, expected] of [
      [
        '20261208-103000-w001',
        { items: [{ text: 'Wrapped items prompt', time: 10 }] },
        'Wrapped items prompt'
      ],
      [
        '20261208-103000-w002',
        { messages: [{ text: 'Wrapped messages prompt', time: 20 }] },
        'Wrapped messages prompt'
      ]
    ] as const) {
      const dir = join(freehandHome, 'sessions', id)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'messages.json'), JSON.stringify(payload))
      expect(
        readFreehandSessionTurnSnapshot({ session: id }, { env: { FREEHAND_HOME: freehandHome } })
          .prompt?.text
      ).toBe(expected)
    }

    for (const effort of ['none', 'low', 'medium', 'high', 'xhigh', 'max']) {
      expect(
        checkAgentLaunchModelPreferences({ agent: 'freehand', model: 'gpt-6.1-sol', effort })
      ).toEqual({ preferences: { model: 'gpt-6.1-sol', effort } })
    }
    const rejected = checkAgentLaunchModelPreferences({
      agent: 'freehand',
      model: 'gpt-6.1-sol',
      effort: 'turbo'
    })
    expect('refusal' in rejected && rejected.refusal.code).toBe('invalid_argument')

    const resolved = resolveAgentSessionOptionLaunch(
      'freehand',
      { model: 'gpt-6.1-sol', effort: 'none' },
      [],
      false
    )
    expect(resolved.args).toEqual(['--model', 'gpt-6.1-sol', '--effort', 'none'])
    expect(resolved.appliedValues).toEqual({ model: 'gpt-6.1-sol', effort: 'none' })
  })
})
