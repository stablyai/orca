import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkAgentLaunchModelPreferences } from '../../../agent-launch/choices/agent-launch-model-preferences'
import { buildAgentResumeStartupPlan } from '../../../agent-launch/startup/tui-agent-resume-startup'
import { extractAgentProviderSession } from '../../../agent-session/lifecycle/agent-session-resume'
import { resolveAgentSessionOptionLaunch } from '../../../agent-session/options/launch/agent-session-option-launch'
import { recognizeAgentProcessFromCommandLine } from '../../../agent-status/process/agent-process-recognition'
import {
  getAgentLabel as getIdentityAgentLabel,
  isClaudeAgent as isIdentityClaudeAgent
} from '../../../agent-status/title/agent-title-identity'
import {
  getAgentLabel as getTerminalAgentLabel,
  isClaudeAgent as isTerminalClaudeAgent,
  resolveExplicitTerminalTitleAgentType,
  resolveTerminalTitleAgentType
} from '../../../agent-status/title/terminal-title-agent-type'
import type { AgentHookEventPayload } from '../../listener-event'
import { admitLegacyAgentStatus, createHookListenerState } from '../../listener-state'
import { normalizeHookPayload } from '../../normalization/normalize-hook-payload'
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
    expect(recognizeAgentProcessFromCommandLine('python3 -mfreehand')?.agent).toBe('freehand')
    expect(recognizeAgentProcessFromCommandLine('python3 -X dev -m freehand')?.agent).toBe(
      'freehand'
    )
    expect(recognizeAgentProcessFromCommandLine('freehand -p "summarize diff"')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand -ptask')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand --print -')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand hello acp')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand "fix tests"')?.agent).toBe('freehand')
    expect(recognizeAgentProcessFromCommandLine('freehand --model acp')?.agent).toBe('freehand')
    expect(recognizeAgentProcessFromCommandLine('freehand status')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand web --port 8123')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand acp')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('freehand --model gpt-6.1-sol acp')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('python3 -m freehand acp')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('python3 -mfreehand -p -')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('python3.exe -mfreehand -p -')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('python3 -X dev -m freehand models')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('python3 -X dev -mfreehand acp')).toBeNull()
    expect(recognizeAgentProcessFromCommandLine('sh /usr/local/bin/freehand models')).toBeNull()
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

  it('keeps turn identity stable on messages.json fallback, enforces size cap, and distinguishes repeated prompts', () => {
    const freehandHome = makeTempDir('orca-fh-fallback-turn-')
    const sessionId = '20261208-110000-fb0001'
    const sessionDir = join(freehandHome, 'sessions', sessionId)
    mkdirSync(join(sessionDir, 'log'), { recursive: true })
    const messagesPath = join(sessionDir, 'messages.json')
    const journalPath = join(sessionDir, 'log', 'journal.jsonl')

    writeFileSync(messagesPath, JSON.stringify([{ items: 0, text: 'Run unit tests', time: 100 }]))
    writeFileSync(
      journalPath,
      `${JSON.stringify({ kind: 'user', text: '<context>env</context>\n\nRun unit tests', ts: 100 })}\n`
    )

    const state = createHookListenerState()
    const paneKey = 'tab-1:leaf-fb'
    const preSnap = readFreehandSessionTurnSnapshot(
      { session: sessionId },
      { env: { FREEHAND_HOME: freehandHome } }
    )
    const preBash = normalizeFreehandEvent(
      state,
      'pre_bash',
      preSnap.prompt?.text ?? '',
      paneKey,
      { session: sessionId, command: 'pnpm test' },
      preSnap
    )
    expect(preBash?.toolInput).toBe('pnpm test')

    // Oversized messages.json (> 2 MiB) is rejected on fd read and falls back to journal.jsonl with identical turn identity.
    writeFileSync(
      messagesPath,
      JSON.stringify([{ items: 0, text: 'x'.repeat(2 * 1024 * 1024 + 64), time: 100 }])
    )
    const postSnap = readFreehandSessionTurnSnapshot(
      { session: sessionId },
      { env: { FREEHAND_HOME: freehandHome } }
    )
    expect(postSnap.prompt?.text).toBe('Run unit tests')
    expect(postSnap.prompt?.interactionKey).toBe(preSnap.prompt?.interactionKey)

    const postBash = normalizeFreehandEvent(
      state,
      'post_bash',
      postSnap.prompt?.text ?? '',
      paneKey,
      { session: sessionId, command: 'pnpm test', exit_code: 0 },
      postSnap
    )
    expect(postBash?.toolInput).toBe('pnpm test')

    // Repeated identical prompt submitted within 5s while journal.jsonl still lags must not bind to turn 1's offset.
    writeFileSync(
      messagesPath,
      JSON.stringify([
        { items: 0, text: 'Run unit tests', time: 100 },
        { items: 1, text: 'Run unit tests', time: 102 }
      ])
    )
    const laggingTurn2Snap = readFreehandSessionTurnSnapshot(
      { session: sessionId },
      { env: { FREEHAND_HOME: freehandHome } }
    )
    expect(laggingTurn2Snap.prompt?.text).toBe('Run unit tests')
    expect(laggingTurn2Snap.prompt?.interactionKey).not.toBe(preSnap.prompt?.interactionKey)

    const turn2PreBash = normalizeFreehandEvent(
      state,
      'pre_bash',
      laggingTurn2Snap.prompt?.text ?? '',
      paneKey,
      { session: sessionId, command: 'pnpm test --watch' },
      laggingTurn2Snap
    )
    expect(turn2PreBash?.toolInput).toBe('pnpm test --watch')

    // Fallback BEFORE journal.jsonl catches up keeps turn 2's key without binding turn 1's offset.
    rmSync(messagesPath)
    const fallbackBeforeCatchUp = readFreehandSessionTurnSnapshot(
      { session: sessionId },
      { env: { FREEHAND_HOME: freehandHome } }
    )
    expect(fallbackBeforeCatchUp.prompt?.text).toBe('Run unit tests')
    expect(fallbackBeforeCatchUp.prompt?.interactionKey).toBe(
      laggingTurn2Snap.prompt?.interactionKey
    )
    const midTurn2PostBash = normalizeFreehandEvent(
      state,
      'post_bash',
      fallbackBeforeCatchUp.prompt?.text ?? '',
      paneKey,
      { session: sessionId, exit_code: 0 },
      fallbackBeforeCatchUp
    )
    expect(midTurn2PostBash?.toolInput).toBe('pnpm test --watch')

    // AFTER journal.jsonl catches up to turn 2, the same turn identity and cached toolInput stay intact.
    writeFileSync(
      journalPath,
      `${[
        JSON.stringify({ kind: 'user', text: '<context>env</context>\n\nRun unit tests', ts: 100 }),
        JSON.stringify({ kind: 'assistant', text: 'Done.', ts: 101 }),
        JSON.stringify({ kind: 'user', text: 'Run unit tests', ts: 102 })
      ].join('\n')}\n`
    )
    const turn2FallbackSnap = readFreehandSessionTurnSnapshot(
      { session: sessionId },
      { env: { FREEHAND_HOME: freehandHome } }
    )
    expect(turn2FallbackSnap.prompt?.text).toBe('Run unit tests')
    expect(turn2FallbackSnap.prompt?.interactionKey).toBe(laggingTurn2Snap.prompt?.interactionKey)
    const afterCatchUpPostBash = normalizeFreehandEvent(
      state,
      'post_bash',
      turn2FallbackSnap.prompt?.text ?? '',
      paneKey,
      { session: sessionId, exit_code: 0 },
      turn2FallbackSnap
    )
    expect(afterCatchUpPostBash?.toolInput).toBe('pnpm test --watch')

    // A third identical prompt appended to journal.jsonl within 5s gets another distinct interactionKey.
    writeFileSync(
      journalPath,
      `${[
        JSON.stringify({ kind: 'user', text: '<context>env</context>\n\nRun unit tests', ts: 100 }),
        JSON.stringify({ kind: 'assistant', text: 'Done.', ts: 101 }),
        JSON.stringify({ kind: 'user', text: 'Run unit tests', ts: 102 }),
        JSON.stringify({ kind: 'assistant', text: 'Done again.', ts: 103 }),
        JSON.stringify({ kind: 'user', text: 'Run unit tests', ts: 104 })
      ].join('\n')}\n`
    )
    const thirdTurnSnap = readFreehandSessionTurnSnapshot(
      { session: sessionId },
      { env: { FREEHAND_HOME: freehandHome } }
    )
    expect(thirdTurnSnap.prompt?.text).toBe('Run unit tests')
    expect(thirdTurnSnap.prompt?.interactionKey).not.toBe(turn2FallbackSnap.prompt?.interactionKey)
    // messages.json read before journal.jsonl exists still keeps turn identity when post_bash falls back to journal.
    const delayedId = '20261208-110500-fb0002'
    const delayedDir = join(freehandHome, 'sessions', delayedId)
    mkdirSync(join(delayedDir, 'log'), { recursive: true })
    writeFileSync(
      join(delayedDir, 'messages.json'),
      JSON.stringify([{ items: 0, text: 'Check lint', time: 400 }])
    )
    const beforeJournal = readFreehandSessionTurnSnapshot(
      { session: delayedId },
      { env: { FREEHAND_HOME: freehandHome } }
    )
    rmSync(join(delayedDir, 'messages.json'))
    writeFileSync(
      join(delayedDir, 'log', 'journal.jsonl'),
      `${JSON.stringify({ kind: 'user', text: 'Check lint', ts: 400 })}\n`
    )
    const afterJournalFallback = readFreehandSessionTurnSnapshot(
      { session: delayedId },
      { env: { FREEHAND_HOME: freehandHome } }
    )
    expect(afterJournalFallback.prompt?.interactionKey).toBe(beforeJournal.prompt?.interactionKey)
  })

  it('captures and preserves Freehand session cwd across hooks and resumes in that directory', () => {
    expect(
      extractAgentProviderSession('freehand', {
        session: '20261208-111000-cwd001',
        cwd: '/Users/dev/project/packages/app'
      })
    ).toEqual({
      key: 'session_id',
      id: '20261208-111000-cwd001',
      cwd: '/Users/dev/project/packages/app'
    })

    const state = createHookListenerState()
    const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
    const admit = (event: AgentHookEventPayload | null) => {
      if (event) {
        admitLegacyAgentStatus(state, 'main-status-update', event, {
          kind: 'current-producer',
          servingReadiness: { servingReady: true }
        })
      }
    }

    const start = normalizeHookPayload(
      state,
      'freehand',
      {
        paneKey,
        tabId: 'tab-1',
        payload: {
          event: 'on_session_start',
          session: '20261208-111000-cwd001',
          cwd: '/Users/dev/project/packages/app'
        }
      },
      'production'
    )
    expect(start?.providerSession).toEqual({
      key: 'session_id',
      id: '20261208-111000-cwd001',
      cwd: '/Users/dev/project/packages/app'
    })
    admit(start)

    // Later hooks that report a different cwd or omit cwd keep the initial session working directory.
    const midTurn = normalizeHookPayload(
      state,
      'freehand',
      {
        paneKey,
        tabId: 'tab-1',
        payload: {
          event: 'pre_bash',
          session: '20261208-111000-cwd001',
          cwd: '/Users/dev/project/other',
          command: 'ls'
        }
      },
      'production'
    )
    expect(midTurn?.providerSession).toEqual({
      key: 'session_id',
      id: '20261208-111000-cwd001',
      cwd: '/Users/dev/project/packages/app'
    })
    admit(midTurn)

    const followUp = normalizeHookPayload(
      state,
      'freehand',
      {
        paneKey,
        tabId: 'tab-1',
        payload: {
          event: 'post_turn',
          session: '20261208-111000-cwd001',
          status: 'replied'
        }
      },
      'production'
    )
    expect(followUp?.providerSession).toEqual({
      key: 'session_id',
      id: '20261208-111000-cwd001',
      cwd: '/Users/dev/project/packages/app'
    })
    admit(followUp)

    // Relaunching the same session via `freehand --resume <id>` from another folder updates cwd on on_session_start.
    const relaunched = normalizeHookPayload(
      state,
      'freehand',
      {
        paneKey,
        tabId: 'tab-1',
        payload: {
          event: 'on_session_start',
          session: '20261208-111000-cwd001',
          cwd: '/Users/dev/project/packages/web'
        }
      },
      'production'
    )
    expect(relaunched?.providerSession).toEqual({
      key: 'session_id',
      id: '20261208-111000-cwd001',
      cwd: '/Users/dev/project/packages/web'
    })
    admit(relaunched)

    // Same-process hooks after relaunch preserve the relaunched folder even when cwd changes or is omitted.
    const afterRelaunchBash = normalizeHookPayload(
      state,
      'freehand',
      {
        paneKey,
        tabId: 'tab-1',
        payload: {
          event: 'pre_bash',
          session: '20261208-111000-cwd001',
          cwd: '/Users/dev/project/other',
          command: 'pwd'
        }
      },
      'production'
    )
    expect(afterRelaunchBash?.providerSession).toEqual({
      key: 'session_id',
      id: '20261208-111000-cwd001',
      cwd: '/Users/dev/project/packages/web'
    })
    admit(afterRelaunchBash)

    // A new Freehand session on the same pane adopts its own cwd.
    const nextSession = normalizeHookPayload(
      state,
      'freehand',
      {
        paneKey,
        tabId: 'tab-1',
        payload: {
          event: 'on_session_start',
          session: '20261208-112000-cwd002',
          cwd: '/Users/dev/project/packages/api'
        }
      },
      'production'
    )
    expect(nextSession?.providerSession).toEqual({
      key: 'session_id',
      id: '20261208-112000-cwd002',
      cwd: '/Users/dev/project/packages/api'
    })

    const plan = buildAgentResumeStartupPlan({
      agent: 'freehand',
      providerSession: afterRelaunchBash!.providerSession!,
      cmdOverrides: {},
      platform: 'darwin',
      launchCwd: '/Users/dev/project'
    })
    expect(plan?.launchCommand).toBe(
      "cd '/Users/dev/project/packages/web' && freehand '--resume' '20261208-111000-cwd001'"
    )
  })

  it('matches only controlled Freehand titles and never hijacks task text mentioning freehand', () => {
    expect(getIdentityAgentLabel('⠋ Implement freehand support')).toBe('Claude Code')
    expect(isIdentityClaudeAgent('⠋ Implement freehand support')).toBe(true)
    expect(getTerminalAgentLabel('⠋ Implement freehand support')).toBe('Claude Code')
    expect(isTerminalClaudeAgent('⠋ Implement freehand support')).toBe(true)
    expect(resolveTerminalTitleAgentType('⠋ Implement freehand support')).toBe('claude')

    expect(getIdentityAgentLabel('OpenCode working on freehand drawing')).toBe('OpenCode')
    expect(getTerminalAgentLabel('OpenCode working on freehand drawing')).toBe('OpenCode')
    expect(resolveTerminalTitleAgentType('OpenCode working on freehand drawing')).toBe('opencode')
    expect(resolveExplicitTerminalTitleAgentType('OpenCode working on freehand drawing')).toBe(
      'opencode'
    )

    for (const nonIdentity of ['freehand drawing notes', 'Freehand: refactor canvas']) {
      expect(getIdentityAgentLabel(nonIdentity)).toBeNull()
      expect(getTerminalAgentLabel(nonIdentity)).toBeNull()
      expect(resolveTerminalTitleAgentType(nonIdentity)).toBeNull()
      expect(resolveExplicitTerminalTitleAgentType(nonIdentity)).toBeNull()
    }

    expect(isIdentityClaudeAgent('⠋ Freehand')).toBe(false)
    expect(isTerminalClaudeAgent('⠋ Freehand')).toBe(false)
    for (const controlled of [
      '⠋ Freehand',
      'Freehand ready',
      'Freehand - action required',
      'Freehand',
      'freehand',
      'freehand.exe'
    ]) {
      expect(getIdentityAgentLabel(controlled)).toBe('Freehand')
      expect(getTerminalAgentLabel(controlled)).toBe('Freehand')
      expect(resolveTerminalTitleAgentType(controlled)).toBe('freehand')
      expect(resolveExplicitTerminalTitleAgentType(controlled)).toBe('freehand')
    }
  })
})
