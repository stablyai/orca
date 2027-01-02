import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { collectAutomationRunUsage } from '../../automations/run-history/run-usage-collection'
import {
  appendFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GROK_ACP_DIALECT } from '../../acp/acp-dialects/grok-dialect'
import { AcpTimelineTranslator } from '../../acp/timeline/acp-timeline-translator'
import { antigravitySessionSlotDir } from '../../antigravity/sessions/antigravity-session-store'
import { ClaudePromptCacheClock } from '../../claude/context-usage/claude-prompt-cache-clock'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { readChatRecords } from './chat-records'
import { collectAgentWindowUsage } from './agent-window-usage'
import {
  readAntigravityTurnUsage,
  sumAntigravityTranscriptUsage
} from './antigravity-transcript-usage'
import { recordChatResponseUsage, sumChatResponseUsage } from './chat-response-usage-ledger'

vi.mock('./chat-records', () => ({ readChatRecords: vi.fn() }))
vi.mock('../../orca-profiles/profile-storage-paths', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getProfileUserDataPath: vi.fn()
}))

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const step = (createdAt: string, tokens: Record<string, number> | null) =>
  JSON.stringify({
    step_index: 0,
    source: 'MODEL',
    type: tokens ? 'PLANNER_RESPONSE' : 'GENERIC',
    status: 'DONE',
    created_at: createdAt,
    ...(tokens ? { model: 'model-a', ...tokens } : {})
  })

async function* linesOf(transcript: string): AsyncGenerator<string> {
  yield* transcript.split('\n')
}

describe('Antigravity transcript usage', () => {
  it('sums the model steps in the window, counting a step stamped in its first second', async () => {
    const transcript = [
      step('2026-06-01T10:00:00Z', {
        input_tokens: 9_000,
        cache_read_tokens: 0,
        output_tokens: 10
      }),
      step('2026-06-01T10:05:00Z', null),
      step('2026-06-01T10:05:01Z', {
        input_tokens: 2_000,
        cache_read_tokens: 7_000,
        output_tokens: 20
      }),
      'not json',
      step('2026-06-01T10:06:00Z', { input_tokens: 1_000, cache_read_tokens: 9_000 }),
      step('2026-06-01T11:00:00Z', { input_tokens: 5_000, cache_read_tokens: 0, output_tokens: 5 })
    ].join('\n')
    // The run started 400 ms into 10:05:01, after the step agy stamped with that second.
    const from = Date.parse('2026-06-01T10:05:01.400Z')
    const to = Date.parse('2026-06-01T10:30:00Z')
    expect(await sumAntigravityTranscriptUsage(linesOf(transcript), from, to)).toEqual({
      steps: 2,
      inputTokens: 3_000,
      cacheReadTokens: 16_000,
      outputTokens: 20,
      model: 'model-a',
      lastStep: 0
    })
    // A chat's next turn starts just after the previous one ended, mid-second. With no cursor that
    // second's step may be either turn's, so the turn is flagged rather than silently short.
    expect(await sumAntigravityTranscriptUsage(linesOf(transcript), from, to, false)).toMatchObject(
      {
        steps: 1,
        inputTokens: 1_000,
        firstSecondSkipped: true
      }
    )
  })

  it("counts a turn's step stamped in the second the previous turn ended, once", async () => {
    const numbered = (index: number, createdAt: string, input: number) =>
      JSON.stringify({ step_index: index, created_at: createdAt, input_tokens: input })
    const transcript = [
      numbered(1, '2026-06-01T10:00:00Z', 4_000),
      // The next turn's first step, written in the same second the previous turn ended.
      numbered(3, '2026-06-01T10:00:00Z', 6_000)
    ].join('\n')
    const previousEnd = Date.parse('2026-06-01T10:00:00.300Z')
    const to = Date.parse('2026-06-01T10:00:30Z')
    expect(
      await sumAntigravityTranscriptUsage(linesOf(transcript), previousEnd + 1, to, false, 1)
    ).toMatchObject({
      steps: 1,
      inputTokens: 6_000,
      lastStep: 3
    })
  })
})

describe('Antigravity chat window usage', () => {
  it("reads the transcript agy wrote in the chat's own session slot, never part of a huge one", async () => {
    const root = await mkdtemp(join(tmpdir(), 'agy-window-usage-'))
    tempDirs.push(root)
    const dataDir = join(root, 'data')
    vi.mocked(getProfileUserDataPath).mockReturnValue(dataDir)
    const logs = join(
      antigravitySessionSlotDir(dataDir, 'chat-1'),
      'brain',
      'conversation-1',
      '.system_generated',
      'logs'
    )
    await mkdir(logs, { recursive: true })
    await writeFile(
      join(logs, 'transcript.jsonl'),
      [
        step('2026-06-01T10:00:05Z', {
          input_tokens: 9_000,
          cache_read_tokens: 0,
          output_tokens: 10
        }),
        step('2026-06-01T10:01:00Z', {
          input_tokens: 1_000,
          cache_read_tokens: 8_000,
          output_tokens: 20
        })
      ].join('\n')
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collector reads only the record's id, provider, homes and chain.
    vi.mocked(readChatRecords).mockReturnValue({
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: join(root, 'account-home') },
        // The newest link wrote no steps, so the usage names the conversation that did.
        providerHandleChain: [
          { handle: { nativeId: 'conversation-1' } },
          { handle: { nativeId: 'conversation-2' } }
        ]
      })
    } as unknown as ReturnType<typeof readChatRecords>)

    const collect = (nextStartedAt: number | null = null) =>
      collectAgentWindowUsage(
        'antigravity',
        {
          worktreeId: null,
          terminalSessionId: null,
          startedAt: Date.parse('2026-06-01T10:00:00Z'),
          completedAt: Date.parse('2026-06-01T10:02:00Z'),
          chatSessionId: 'chat-1',
          nextStartedAt
        },
        { claudeUsage: null, codexUsage: null }
      )
    // The follow-up began 400 ms into 10:01:00, so the step stamped with that second is its own.
    expect(await collect(Date.parse('2026-06-01T10:01:00.400Z'))).toMatchObject({
      status: 'known',
      inputTokens: 9_000
    })
    expect(await collect()).toMatchObject({
      status: 'known',
      inputTokens: 10_000,
      cacheReadTokens: 8_000,
      outputTokens: 30,
      providerSessionId: 'conversation-1'
    })

    // Past 64 MiB the read stops, and the steps already read are not reported as the whole.
    await appendFile(
      join(logs, 'transcript.jsonl'),
      `\n${`${' '.repeat(1024 * 1024 - 1)}\n`.repeat(64)}`
    )
    expect(await collect()).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'scan_failed'
    })
  })
})

describe('chat response usage ledger', () => {
  it("counts a Grok subagent's responses toward its root chat", () => {
    const grok = new AcpTimelineTranslator({ sessionId: 'session-1', dialect: GROK_ACP_DIALECT })
    grok.openPrompt('prompt:p1:4', 1)
    const frames = readFileSync(
      join(__dirname, '../../acp/fixtures/s7-subagent-background.jsonl'),
      'utf8'
    )
    for (const [index, line] of frames.trim().split('\n').entries()) {
      const { direction, message } = JSON.parse(line)
      if (direction === 'in' && message.method) {
        grok.notification(message.method, message.params, index)
      }
    }
    // Three root responses and two from the subagent.
    expect(sumChatResponseUsage(['session-1'], 0, 1_000)).toMatchObject({
      responses: 5,
      inputTokens: 45_957,
      cacheReadInputTokens: 47_488,
      outputTokens: 618
    })
  })

  it('sums only the given sessions inside the window', () => {
    const usage = (input: number, read: number, write: number) => ({
      inputTokens: input,
      cacheReadInputTokens: read,
      cacheCreationInputTokens: write,
      outputTokens: 1
    })
    recordChatResponseUsage('session-a', 1_000, usage(100, 900, 50))
    recordChatResponseUsage('session-a', 2_000, usage(10, 990, 0))
    recordChatResponseUsage('session-b', 2_000, usage(7, 7, 7))
    recordChatResponseUsage('session-a', 9_000, usage(5, 5, 5))
    expect(sumChatResponseUsage(['session-a', 'session-a'], 1_000, 2_000)).toEqual({
      responses: 2,
      complete: true,
      inputTokens: 110,
      cacheReadInputTokens: 1_890,
      cacheCreationInputTokens: 50,
      outputTokens: 2
    })
    expect(sumChatResponseUsage(['session-c'], 0, 10_000).responses).toBe(0)
  })

  it('says a window is short once a session dropped a response inside it', () => {
    const usage = {
      inputTokens: 1,
      cacheReadInputTokens: 1,
      cacheCreationInputTokens: 0,
      outputTokens: 1
    }
    // One more than a session keeps: the first response, at 1, is dropped.
    for (let at = 1; at <= 4_097; at++) {
      recordChatResponseUsage('session-long', at, usage)
    }
    expect(sumChatResponseUsage(['session-long'], 1, 5_000).complete).toBe(false)
    expect(sumChatResponseUsage(['session-long'], 2, 5_000)).toMatchObject({
      complete: true,
      responses: 4_096
    })
    // A clock that stepped back: the newest loss stays the mark, not the last one dropped.
    recordChatResponseUsage('session-back', 10_000, usage)
    recordChatResponseUsage('session-back', 9_000, usage)
    for (let at = 20_001; at <= 24_096; at++) {
      recordChatResponseUsage('session-back', at, usage)
    }
    expect(sumChatResponseUsage(['session-back'], 9_500, 30_000).complete).toBe(false)
  })

  it("takes a Claude response's prompt from message_start and its final output from message_delta", () => {
    const clock = new ClaudePromptCacheClock()
    const frame = (event: Record<string, unknown>) => ({
      message: { type: 'stream_event', parent_tool_use_id: null, session_id: 'session-out', event },
      observedAt: 1_000
    })
    const usage = {
      input_tokens: 2,
      cache_creation_input_tokens: 16_754,
      cache_read_input_tokens: 0,
      output_tokens: 16
    }
    clock.observe(frame({ type: 'message_start', message: { usage } }))
    clock.observe(frame({ type: 'message_delta', usage: { ...usage, output_tokens: 81 } }))
    expect(sumChatResponseUsage(['session-out'], 0, 2_000)).toMatchObject({
      responses: 1,
      inputTokens: 2,
      cacheCreationInputTokens: 16_754,
      outputTokens: 81
    })
  })
})

describe('Grok chat window usage', () => {
  it('reads a session named twice in the chain once, and stops where the next run started', async () => {
    const link = { handle: { nativeId: 'grok-session' } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collector reads only getRecord's provider and chain.
    vi.mocked(readChatRecords).mockReturnValue({
      getRecord: () => ({ provider: 'grok', providerHandleChain: [link, link] })
    } as unknown as ReturnType<typeof readChatRecords>)
    // After the ledger's start, whenever the suite runs.
    const start = Date.parse('2099-01-01T00:00:00Z')
    const usage = (read: number) => ({
      inputTokens: 1_000,
      cacheReadInputTokens: read,
      cacheCreationInputTokens: 0,
      outputTokens: 10
    })
    recordChatResponseUsage('grok-session', start + 100, usage(40_000))
    recordChatResponseUsage('grok-session', start + 30_000, usage(45_000))
    // The next Dispatch's first response, inside the first one's tail.
    recordChatResponseUsage('grok-session', start + 50_000, usage(90_000))

    const result = await collectAgentWindowUsage(
      'grok',
      {
        worktreeId: null,
        terminalSessionId: null,
        startedAt: start,
        completedAt: start + 40_000,
        chatSessionId: 'chat-1',
        nextStartedAt: start + 45_000
      },
      { claudeUsage: null, codexUsage: null }
    )
    expect(result).toMatchObject({ status: 'known', inputTokens: 2_000, cacheReadTokens: 85_000 })
  })

  it("leaves out the chat's next turn, which answered before the finished run was measured", async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collector reads only getRecord's provider and chain.
    vi.mocked(readChatRecords).mockReturnValue({
      getRecord: () => ({
        provider: 'grok',
        providerHandleChain: [{ handle: { nativeId: 'grok-run' } }]
      })
    } as unknown as ReturnType<typeof readChatRecords>)
    const start = Date.parse('2099-03-01T00:00:00Z')
    const respond = (second: number, inputTokens: number) =>
      recordChatResponseUsage('grok-run', start + second * 1_000, {
        inputTokens,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        outputTokens: 1
      })
    respond(10, 1_000)
    respond(25, 7)
    vi.useFakeTimers({ now: start + 30_000 })
    try {
      const usage = await collectAutomationRunUsage({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: collection reads only the automation's agent and target.
        automation: { agentId: 'grok', executionTargetType: 'local' } as Automation,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: collection reads only these fields of a run.
        run: {
          status: 'completed',
          sessionKind: 'chat',
          chatSessionId: 'chat-1',
          startedAt: start
        } as AutomationRun,
        turnEndedAt: start + 20_000,
        claudeUsage: null,
        codexUsage: null
      })
      expect(usage).toMatchObject({ status: 'known', inputTokens: 1_000 })
    } finally {
      vi.useRealTimers()
    }
  })

  it('names the last session that answered in the window, not a newer empty link', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collector reads only getRecord's provider and chain.
    vi.mocked(readChatRecords).mockReturnValue({
      getRecord: () => ({
        provider: 'grok',
        providerHandleChain: [
          { handle: { nativeId: 'grok-answered' } },
          { handle: { nativeId: 'grok-silent' } }
        ]
      })
    } as unknown as ReturnType<typeof readChatRecords>)
    const start = Date.parse('2099-02-01T00:00:00Z')
    recordChatResponseUsage('grok-answered', start + 100, {
      inputTokens: 1_000,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 10
    })
    const result = await collectAgentWindowUsage(
      'grok',
      {
        worktreeId: null,
        terminalSessionId: null,
        startedAt: start,
        completedAt: start + 40_000,
        chatSessionId: 'chat-1'
      },
      { claudeUsage: null, codexUsage: null }
    )
    expect(result).toMatchObject({ status: 'known', providerSessionId: 'grok-answered' })
  })
})

describe('Claude chat window usage with usage tracking off', () => {
  it("reads the chat's live meters instead of the disabled usage store", async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the collector reads only getRecord's provider and chain.
    vi.mocked(readChatRecords).mockReturnValue({
      getRecord: () => ({
        provider: 'claude',
        providerHandleChain: [{ handle: { nativeId: 'claude-session' } }]
      })
    } as unknown as ReturnType<typeof readChatRecords>)
    const start = Date.parse('2099-02-01T00:00:00Z')
    recordChatResponseUsage('claude-session', start + 1_000, {
      inputTokens: 500,
      cacheReadInputTokens: 60_000,
      cacheCreationInputTokens: 2_000,
      outputTokens: 40
    })
    const disabled = {
      getAutomationRunUsage: async () => {
        // The chat takes another turn while the backend answers.
        recordChatResponseUsage('claude-session', start + 20_000, {
          inputTokens: 900,
          cacheReadInputTokens: 1_000,
          cacheCreationInputTokens: 0,
          outputTokens: 5
        })
        return {
          status: 'unavailable' as const,
          provider: 'claude' as const,
          model: null,
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          cacheWriteTokens: null,
          reasoningOutputTokens: null,
          totalTokens: null,
          estimatedCostUsd: null,
          estimatedCostSource: null,
          providerSessionId: null,
          attribution: null,
          collectedAt: start,
          unavailableReason: 'usage_not_enabled' as const,
          unavailableMessage: 'Claude usage tracking is not enabled.'
        }
      }
    }
    const collect = (turn: { turnStartedAt?: number | null; nextStartedAt?: number }) =>
      collectAgentWindowUsage(
        'claude',
        {
          worktreeId: null,
          terminalSessionId: null,
          startedAt: start,
          completedAt: start + 10_000,
          chatSessionId: 'chat-2',
          ...turn
        },
        { claudeUsage: disabled, codexUsage: null }
      )
    const own = {
      status: 'known',
      inputTokens: 500,
      cacheReadTokens: 60_000,
      cacheWriteTokens: 2_000
    }
    expect(await collect({})).toMatchObject(own)
    // A worker's task sent at the start waited behind a turn that answered at 500 ms.
    recordChatResponseUsage('claude-session', start + 500, {
      inputTokens: 7,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
      outputTokens: 1
    })
    expect(
      await collect({ turnStartedAt: start + 800, nextStartedAt: start + 15_000 })
    ).toMatchObject(own)
    expect(await collect({ turnStartedAt: null })).toMatchObject({ status: 'unavailable' })
  })
})

describe('Antigravity bot turns read at the same time', () => {
  it('still counts each step for one turn', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'agy-turns-'))
    vi.mocked(getProfileUserDataPath).mockReturnValue(dataDir)
    try {
      const id = '11111111-2222-4333-8444-555555555555'
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader uses only the chat's id and homes.
      const chat = {
        sessionId: 'chat-4',
        accountHome: { variable: 'GEMINI_HOME', path: join(dataDir, 'account-home') }
      } as unknown as Parameters<typeof readAntigravityTurnUsage>[0]
      const logs = join(
        antigravitySessionSlotDir(dataDir, 'chat-4'),
        'brain',
        id,
        '.system_generated',
        'logs'
      )
      mkdirSync(logs, { recursive: true })
      const numbered = (index: number, createdAt: string, input: number) =>
        JSON.stringify({ step_index: index, created_at: createdAt, input_tokens: input })
      const transcript = join(logs, 'transcript.jsonl')
      const at = (time: string) => Date.parse(`2026-06-01T${time}Z`)
      writeFileSync(transcript, numbered(1, '2026-06-01T09:59:30Z', 4_000))
      await readAntigravityTurnUsage(chat, id, at('09:59:00'), at('10:00:00.300'))
      // The next turn's first step lands in the second the first turn ended in.
      appendFileSync(
        transcript,
        [
          '',
          numbered(3, '2026-06-01T10:00:00Z', 6_000),
          numbered(5, '2026-06-01T10:00:20Z', 1_000)
        ].join('\n')
      )
      // Two later turns end before the first of them has been read.
      const [second, third] = await Promise.all([
        readAntigravityTurnUsage(chat, id, at('10:00:00.301'), at('10:00:00.600')),
        readAntigravityTurnUsage(chat, id, at('10:00:00.601'), at('10:00:30'))
      ])
      expect(second?.inputTokens).toBe(6_000)
      expect(third?.inputTokens).toBe(1_000)
    } finally {
      rmSync(dataDir, { recursive: true, force: true })
    }
  })
})
