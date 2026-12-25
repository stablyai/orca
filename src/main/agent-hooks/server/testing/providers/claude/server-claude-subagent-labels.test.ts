import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const SESSION = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const PARSER = 'a9de070bc47af3cd6'
const DOCS = 'ae0d714969e71ad04'
const RESEARCHER = 'a4bc50c955982de36'
const REVIEWER = 'areviewer-6d3cb5b52120b7bf'
const ESCAPING = 'x/../../outside'
let root: string
let server: AgentHookServer

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'orca-claude-subagent-labels-'))
  mkdirSync(join(root, SESSION, 'subagents'), { recursive: true })
  server = new AgentHookServer()
  await server.start({ env: 'production' })
  await hook({ hook_event_name: 'UserPromptSubmit', prompt: 'review it' })
})

afterEach(() => {
  server.stop()
  rmSync(root, { recursive: true, force: true })
})

async function hook(payload: Record<string, unknown>): Promise<void> {
  const session = { session_id: SESSION, transcript_path: join(root, `${SESSION}.jsonl`) }
  const response = await postHookEvent(server, buildBody({ ...session, ...payload }))
  expect(response.status).toBe(204)
}

const agent = (agent_id: string) => ({ agent_id, agent_type: 'general-purpose' })
const start = (id: string) => hook({ hook_event_name: 'SubagentStart', ...agent(id) })
const answerLaunch = (agentId: string, tool_input: Record<string, string>) =>
  hook({
    hook_event_name: 'PostToolUse',
    tool_name: 'Agent',
    tool_input: { subagent_type: 'general-purpose', ...tool_input },
    tool_response: { isAsync: true, status: 'async_launched', agentId }
  })

function writeMetadata(file: string, launch: { name?: string; description: string }): void {
  const metadata = { agentType: 'general-purpose', ...launch, toolUseId: 'toolu_01' }
  writeFileSync(join(root, SESSION, `${file}.meta.json`), JSON.stringify(metadata))
}

const row = () => server.getStatusSnapshotForPane(PANE)[0]
const labels = () =>
  Object.fromEntries((row()?.subagents ?? []).map(({ id, description }) => [id, description]))
const useTool = (id: string) =>
  hook({
    hook_event_name: 'PreToolUse',
    ...agent(id),
    tool_name: 'Bash',
    tool_input: { command: 'ls' },
    tool_use_id: `toolu_${id}`
  })

/** Resolves when a published row gives the agent this label. */
function labelled(id: string, label: string): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = server.subscribeEnrichedStatus(({ payload }) => {
      if (payload.subagents?.some((shown) => shown.id === id && shown.description === label)) {
        unsubscribe()
        resolve()
      }
    })
  })
}

it('names each of several agents of one type from its own metadata file, for good', async () => {
  writeMetadata('outside', { description: 'Not an agent' })
  await start(ESCAPING)
  await start(PARSER)
  await start(DOCS)
  await useTool(ESCAPING)
  const docsNamed = labelled(DOCS, 'docs-checker')
  writeMetadata(`subagents/agent-${DOCS}`, { name: 'docs-checker', description: 'Check the docs' })
  await useTool(DOCS)
  await docsNamed
  expect(labels()).toEqual({
    [ESCAPING]: undefined,
    [PARSER]: undefined,
    [DOCS]: 'docs-checker'
  })

  const parserNamed = labelled(PARSER, 'Review the parser')
  writeMetadata(`subagents/agent-${PARSER}`, { description: 'Review the\nparser' })
  await useTool(PARSER)
  await parserNamed
  await hook({
    hook_event_name: 'Stop',
    background_tasks: [ESCAPING, PARSER, DOCS].map((id) => ({
      id,
      type: 'subagent',
      status: 'running',
      agent_type: 'general-purpose',
      description: ''
    }))
  })
  expect(labels()).toEqual({
    [ESCAPING]: undefined,
    [PARSER]: 'Review the parser',
    [DOCS]: 'docs-checker'
  })
})

it('names an agent from its own name or its launch answer without a metadata file', async () => {
  // Claude posts the launch answer and the agent's start from separate processes, in either order.
  await answerLaunch(PARSER, { description: 'Review the parser' })
  await start(PARSER)
  await start(DOCS)
  await start(REVIEWER)
  await start(RESEARCHER)
  await answerLaunch(RESEARCHER, { name: 'researcher', description: 'Find earlier reports' })
  const others = { [DOCS]: undefined, [REVIEWER]: 'reviewer', [RESEARCHER]: 'researcher' }
  expect(labels()).toEqual({ ...others, [PARSER]: 'Review the parser' })

  await hook({ hook_event_name: 'SubagentStop', ...agent(PARSER) })
  expect(labels()).toEqual(others)
  await start(PARSER)
  expect(labels()).toEqual({ ...others, [PARSER]: 'Review the parser' })
})

it("keeps an agent's permission wait open when the agent gets its name during it", async () => {
  const read = { tool_name: 'Read', tool_input: { file_path: 'a.ts' }, tool_use_id: 'toolu_03' }
  const bash = { ...agent(DOCS), tool_name: 'Bash', tool_input: { command: 'rm -r build' } }
  writeMetadata(`subagents/agent-${DOCS}`, { description: 'Check the docs' })
  await hook({ hook_event_name: 'PreToolUse', ...read })
  const named = labelled(DOCS, 'Check the docs')
  await hook({ hook_event_name: 'PermissionRequest', ...bash })
  await named
  expect(row()).toMatchObject({ state: 'waiting', toolName: 'Bash' })

  // A parallel call ends while the dialog is still open.
  await hook({ hook_event_name: 'PostToolUse', ...read, tool_response: {} })
  expect(row()?.state).toBe('waiting')

  await hook({ hook_event_name: 'SubagentStop', ...agent(DOCS) })
  expect(row()?.state).toBe('working')
})
