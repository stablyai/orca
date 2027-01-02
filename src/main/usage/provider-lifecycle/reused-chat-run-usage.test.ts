import { appendFile, mkdir, writeFile, rm } from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSnapshot } from '#shared/agent-session/journal/agent-session-journal-types'
import { resolveChatAutomationRun } from '../../automations/observation/automation-chat-run-observation'
import { readClaudeReusedChatWindowUsage } from '../../claude-usage/claude-reused-chat-window-usage'
import { resolveAutomationRunUsage } from '../../claude-usage/claude-usage-automation-attribution'
import type { ClaudeUsagePersistedState } from '../../claude-usage/types'

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('node:os', async (load) => {
  const os = await load<typeof NodeOs>()
  const { mkdtempSync } = await import('node:fs')
  const { join } = await import('node:path')
  home.path = mkdtempSync(join(os.tmpdir(), 'orca-claude-automation-'))
  return { ...os, homedir: () => home.path }
})

afterAll(async () => {
  await rm(home.path, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

const at = (minute: number) => Date.UTC(2026, 11, 26, 10, minute)
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

function transcriptFixture(session: number) {
  const sessionId = uuid(session)
  const profile = join(home.path, 'other-account', 'projects')
  const project = join(profile, 'work')
  const path = join(project, `${sessionId}.jsonl`)
  const line = (row: object) => `${JSON.stringify(row)}\n`
  const common = (id: number, parent: number | null, minute: number) => ({
    sessionId,
    uuid: uuid(id),
    parentUuid: parent === null ? null : uuid(parent),
    timestamp: new Date(at(minute)).toISOString(),
    cwd: project,
    isSidechain: false
  })
  const prompt = (id: number, parent: number | null, minute: number) =>
    line({
      ...common(id, parent, minute),
      type: 'user',
      message: { role: 'user', content: 'Run the check' }
    })
  const answer = (id: number, parent: number, minute: number, input: number, output: number) =>
    line({
      ...common(id, parent, minute),
      type: 'assistant',
      apiBlockIndex: 0,
      message: {
        id: `msg-${id}`,
        role: 'assistant',
        model: 'claude-opus-4-5',
        content: [{ type: 'text', text: 'Done' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: input, output_tokens: output }
      }
    })
  const submit = async (promptId: number, replyId: number) => {
    const key = (id: string) => agentJournalItemKey({ provider: 'claude', sessionId, uuid: id })
    const snapshot: AgentJournalSnapshot = {
      sessionId: 'orca-chat',
      cursor: { epoch: 'epoch', sequence: 2 },
      submissions: [
        {
          clientMessageId: 'automation',
          fence: 1,
          payloadFingerprint: '',
          dispatchState: 'accepted',
          providerItemId: key(uuid(promptId)),
          reason: null,
          submittedAt: at(0),
          resolvedAt: at(3),
          queuedMessageId: 'queued-automation'
        }
      ],
      items: [
        {
          itemId: 'live-turn',
          revision: 1,
          sequence: 1,
          observedAt: at(3),
          body: {
            kind: 'turn',
            turnId: uuid(promptId),
            userItemId: key(uuid(promptId)),
            state: 'completed',
            outcome: 'success',
            startedAt: at(3),
            completedAt: at(5)
          }
        },
        {
          itemId: key(`block:msg-${replyId}:0`),
          revision: 1,
          sequence: 2,
          observedAt: at(4),
          turnScope: { kind: 'turn', turnItemId: 'live-turn' },
          body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done' }] }
        }
      ]
    }
    const { observation } = resolveChatAutomationRun(snapshot, 'automation', 'Claude')
    const state: ClaudeUsagePersistedState = {
      // No whole-session estimate is available to substitute for the actual turn.
      sessions: [],
      dailyAggregates: [],
      scanState: {
        enabled: true,
        lastScanStartedAt: null,
        lastScanCompletedAt: null,
        lastScanError: null
      },
      schemaVersion: 7,
      worktreeFingerprint: null,
      processedFiles: []
    }
    return resolveAutomationRunUsage(
      {
        worktreeId: null,
        terminalSessionId: null,
        providerSessionId: sessionId,
        startedAt: at(0),
        completedAt: at(5),
        claudeChatTurn: observation?.claudeChatTurn
      },
      {
        getState: () => state,
        refresh: async () => ({ lastScanError: null }),
        isScanning: () => false,
        readChatTurn: (turn) => readClaudeReusedChatWindowUsage(turn, [profile])
      },
      { retryDelaysMs: [], now: () => at(5) }
    )
  }
  return { sessionId, project, path, line, common, prompt, answer, submit }
}

it('counts the queued Claude turn from its account transcript when the prior run is in the same chat', async () => {
  vi.stubEnv('ORCA_USER_DATA_PATH', home.path)
  const f = transcriptFixture(1)
  await mkdir(f.project, { recursive: true })
  await writeFile(
    f.path,
    f.prompt(11, null, 0) +
      f.answer(12, 11, 2, 300, 200) +
      f.prompt(13, 12, 3) +
      f.answer(14, 13, 4, 1200, 200) +
      f.prompt(15, 14, 5) +
      f.answer(16, 15, 6, 5000, 1000)
  )
  expect(await f.submit(13, 14)).toMatchObject({ status: 'known', totalTokens: 1400 })

  const agents = join(f.project, f.sessionId, 'subagents')
  await mkdir(join(agents, 'model-calls'), { recursive: true })
  await writeFile(join(agents, 'model-calls', 'calls.jsonl.record'), '{}\n')
  expect(await f.submit(13, 14)).toMatchObject({ status: 'known', totalTokens: 1400 })
  await mkdir(join(agents, 'workflows'))
  expect(await f.submit(13, 14)).toMatchObject({ status: 'unavailable', totalTokens: null })

  await rm(agents, { recursive: true })
  await writeFile(agents, 'This entry cannot be listed as a directory')
  expect(await f.submit(13, 14)).toMatchObject({ status: 'unavailable', totalTokens: null })
})

it('leaves Claude usage unavailable until the automation reply is logged, even when another reply is in the run window', async () => {
  vi.stubEnv('ORCA_USER_DATA_PATH', home.path)
  const f = transcriptFixture(2)
  await mkdir(f.project, { recursive: true })
  await writeFile(
    f.path,
    f.prompt(21, null, 0) + f.answer(22, 21, 3, 300, 200) + f.prompt(23, 22, 3)
  )
  expect(await f.submit(23, 24)).toMatchObject({ status: 'unavailable', totalTokens: null })
  await appendFile(f.path, f.answer(24, 23, 4, 1200, 200))
  expect(await f.submit(23, 24)).toMatchObject({ status: 'known', totalTokens: 1400 })
})

it('counts a turn’s side-by-side calls, short agent log and replies after its last text, once all are logged', async () => {
  vi.stubEnv('ORCA_USER_DATA_PATH', home.path)
  const f = transcriptFixture(3)
  const assistant = (
    id: number,
    parent: number,
    minute: number,
    message: { id: string; content: object[]; stop_reason: string; usage: object },
    apiBlockIndex = 0
  ) =>
    f.line({
      ...f.common(id, parent, minute),
      type: 'assistant',
      apiBlockIndex,
      message: { role: 'assistant', model: 'claude-opus-4-5', ...message }
    })
  const calls = { id: 'msg-32', stop_reason: 'tool_use', usage: { input_tokens: 100 } }
  const call = (id: string, name: string) => [{ type: 'tool_use', id, name, input: {} }]
  const result = (id: number, parent: number, toolUseId: string, toolUseResult?: object) =>
    f.line({
      ...f.common(id, parent, 3),
      type: 'user',
      toolUseResult,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' }]
      }
    })
  const agents = join(f.project, f.sessionId, 'subagents')
  await mkdir(agents, { recursive: true })
  const agentLog = join(agents, 'agent-a1.jsonl')
  await writeFile(agentLog, f.answer(41, 40, 3, 30, 0))
  const through = (lastText: string) =>
    f.prompt(31, null, 3) +
    assistant(32, 31, 3, {
      ...calls,
      content: [{ type: 'text', text: 'Checking' }]
    }) +
    assistant(33, 32, 3, { ...calls, content: call('agent', 'Agent') }, 1) +
    assistant(34, 33, 3, { ...calls, content: call('read', 'Read') }, 2) +
    result(35, 33, 'agent', { status: 'completed', agentId: 'a1' }) +
    f.line({ ...f.common(36, 35, 3), type: 'attachment', attachment: { type: 'hook_success' } }) +
    result(37, 34, 'read') +
    lastText
  const thinking = (time: number) =>
    assistant(38, 37, time, {
      id: 'msg-38',
      content: [{ type: 'thinking', thinking: 'Nothing to add' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 200 }
    })
  const unavailable = { status: 'unavailable', totalTokens: null }

  await writeFile(f.path, through(''))
  expect(await f.submit(31, 32)).toMatchObject(unavailable)
  await writeFile(f.path, through(thinking(4)))
  expect(await f.submit(31, 32)).toMatchObject({ status: 'known', totalTokens: 330 })

  await appendFile(agentLog, '{"type":"assistant"')
  expect(await f.submit(31, 32)).toMatchObject(unavailable)
  await writeFile(agentLog, f.answer(41, 40, 3, 30, 0))
  await writeFile(
    f.path,
    through(thinking(4)).replaceAll('T10:03:00.000Z","cwd"', 'T99:03:00.000Z","cwd"')
  )
  expect(await f.submit(31, 32)).toMatchObject(unavailable)
})
