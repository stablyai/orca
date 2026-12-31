import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import type { AutomationUsageInput } from '#shared/backend/backend-service-contract'
import { resolveAutomationRunUsage } from '../../claude-usage/claude-usage-automation-attribution'
import type { ClaudeUsagePersistedState, ClaudeUsageSession } from '../../claude-usage/types'
import { resolveCodexAutomationRunUsage } from '../../codex-usage/codex-automation-run-attribution'
import type { CodexUsagePersistedState, CodexUsageSession } from '../../codex-usage/types'

// The transcript lookups read the home folder: it must never be the real one.
const root = await vi.hoisted(async () => {
  const { mkdtempSync, realpathSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'orca-reused-chat-usage-')))
  for (const name of ['HOME', 'USERPROFILE', 'ORCA_USER_DATA_PATH', 'CODEX_HOME']) {
    vi.stubEnv(name, dir)
  }
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  return dir
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

const folder = join(root, 'bot-folder')
const at = (time: string): string => `2026-12-26T${time}:00.000Z`
const ms = (time: string): number => Date.parse(at(time))
// The chat began the day before; run 1 is 10:00-10:05, someone chats at 10:30, run 2 is 11:00-11:05.
const runs = [
  { startedAt: ms('10:00'), completedAt: ms('10:05') },
  { startedAt: ms('11:00'), completedAt: ms('11:05') }
]
const runInput = (sessionId: string, run: (typeof runs)[number]): AutomationUsageInput => ({
  worktreeId: 'folder:bot',
  terminalSessionId: null,
  providerSessionId: sessionId,
  ...run
})

async function writeJsonl(path: string[], rows: object[]): Promise<void> {
  await mkdir(join(root, ...path.slice(0, -1)), { recursive: true })
  await writeFile(join(root, ...path), rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
}

it('counts only the turns inside each run of a reused Claude chat', async () => {
  const sessionId = '00000000-0000-4000-8000-0000000000c1'
  const turn = (id: string, timestamp: string, input: number, output: number) => ({
    type: 'assistant',
    sessionId,
    timestamp,
    cwd: folder,
    requestId: `req-${id}`,
    uuid: `uuid-${id}`,
    message: {
      id: `msg-${id}`,
      model: 'claude-opus-4-5',
      usage: { input_tokens: input, output_tokens: output }
    }
  })
  await writeJsonl(
    ['.claude', 'projects', '-bot-folder', `${sessionId}.jsonl`],
    [
      turn('a', '2026-12-25T09:00:00.000Z', 50_000, 1_000),
      turn('b', at('10:01'), 600, 120),
      turn('c', at('10:04'), 400, 80),
      turn('d', at('10:30'), 9_000, 900),
      turn('e', at('11:02'), 2_000, 400)
    ]
  )
  // The index already holds the session from before the runs.
  const indexed: Partial<ClaudeUsageSession> = {
    sessionId,
    firstTimestamp: '2026-12-25T09:00:00.000Z',
    lastTimestamp: at('10:30'),
    lastCwd: folder,
    locationBreakdown: []
  }
  const access = {
    getState: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only sessions and scanState.enabled.
      ({
        sessions: [indexed],
        scanState: { enabled: true }
      }) as unknown as ClaudeUsagePersistedState,
    refresh: async () => ({ lastScanError: null }),
    isScanning: () => false
  }

  const [first, second] = await Promise.all(
    runs.map((run) => resolveAutomationRunUsage(runInput(sessionId, run), access))
  )

  expect(first).toMatchObject({
    status: 'known',
    inputTokens: 1_000,
    outputTokens: 200,
    totalTokens: 1_200,
    providerSessionId: sessionId
  })
  expect(first.estimatedCostUsd).toBeCloseTo(0.01, 10)
  expect(second).toMatchObject({ status: 'known', inputTokens: 2_000, totalTokens: 2_400 })
  expect(second.estimatedCostUsd).toBeCloseTo(0.02, 10)
})

it('counts only the token totals Codex logged inside each run of a reused chat', async () => {
  const threadId = '00000000-0000-4000-8000-0000000000d1'
  const total = (timestamp: string, input: number, output: number) => ({
    type: 'event_msg',
    timestamp,
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: {
          input_tokens: input,
          output_tokens: output,
          total_tokens: input + output
        }
      }
    }
  })
  await writeJsonl(
    ['sessions', '2026', '12', '25', `rollout-2026-12-25T09-00-00-${threadId}.jsonl`],
    [
      {
        type: 'session_meta',
        timestamp: '2026-12-25T09:00:00.000Z',
        payload: { id: threadId, cwd: folder }
      },
      {
        type: 'turn_context',
        timestamp: '2026-12-25T09:00:00.000Z',
        payload: { turn_id: 't1', model: 'gpt-5' }
      },
      total('2026-12-25T09:01:00.000Z', 50_000, 1_000),
      total(at('10:02'), 51_000, 1_100),
      total(at('10:30'), 52_000, 1_200),
      total(at('11:03'), 56_000, 1_400)
    ]
  )
  const indexed: Partial<CodexUsageSession> = {
    sessionId: threadId,
    rootSessionId: threadId,
    firstTimestamp: '2026-12-25T09:01:00.000Z',
    lastTimestamp: at('10:30'),
    locationBreakdown: []
  }
  const deps = {
    getState: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only sessions and scanState.enabled.
      ({
        sessions: [indexed],
        scanState: { enabled: true }
      }) as unknown as CodexUsagePersistedState,
    refresh: async () => ({ lastScanError: null }),
    isScanning: () => false
  }

  const [first, second] = await Promise.all(
    runs.map((run) => resolveCodexAutomationRunUsage(runInput(threadId, run), deps))
  )

  expect(first).toMatchObject({
    status: 'known',
    inputTokens: 1_000,
    outputTokens: 100,
    totalTokens: 1_100,
    providerSessionId: threadId
  })
  expect(first.estimatedCostUsd).toBeCloseTo(0.00225, 10)
  expect(second).toMatchObject({ status: 'known', inputTokens: 4_000, totalTokens: 4_200 })
  expect(second.estimatedCostUsd).toBeCloseTo(0.007, 10)
})
