import type * as ForeignSqliteReaderSpawn from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readCodexSubagentAssignment } from './codex-subagent-assignment-read'
import { codexAssignmentFromParentCalls } from './codex-subagent-assignment-records'
import { codexJournalItem } from '../../structured/items/codex-structured-item-translation'
import { projectStructuredItemsToNativeChat } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { nativeChatSubagentHandoff } from '../../../../shared/native-chat/transcript/subagents/native-chat-subagent-handoff'
import SyncDatabase from '../../../sqlite/sync-database'
import { readIndexedCodexSubagentAssignment } from '../index/codex-indexed-subagent-assignment'
import { namedCodexSubagentParent } from '../../../native-chat/agent-session-wire/host/structured-agent-session-subagent-assignment'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  createRestTestRig,
  REST_TEST_CALLER
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_SESSION,
  hostTestAttachParams
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

const { indexedReader } = await vi.hoisted(async () => {
  const { ForeignSqliteReaderClient } =
    await import('../../../foreign-sqlite-readers/foreign-sqlite-reader-client')
  const { handleForeignSqliteReaderRequest } =
    await import('../../../foreign-sqlite-readers/foreign-sqlite-reader-dispatch')
  const { inProcessWorker } = await import('../../../worker-threads/in-process-worker.test-fixture')
  return {
    indexedReader: new ForeignSqliteReaderClient({
      workerFactory: inProcessWorker(handleForeignSqliteReaderRequest).factory
    })
  }
})
vi.mock('../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof ForeignSqliteReaderSpawn>()),
  readCodexRolloutPath: (home: string, thread: string) =>
    indexedReader.readCodexRolloutPath(home, thread)
}))

const CHILD = '01a239e1-eab2-7171-90b6-d6af9f6334e5'
const PARENT = '01a20677-b19c-7a10-8cb6-1ede62a817c2'
const CREATED = '2026-12-03T03:10:36.748Z'
const ASSIGNMENT = 'Review the parser for edge cases. Report findings without changing files.'
const AGENT_PATH = '/root/parser_review'
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function record(type: string, payload: unknown, timestamp = CREATED): string {
  return JSON.stringify({ type, timestamp, payload })
}

function spawn(callId: string, message = ASSIGNMENT): string {
  return record(
    'response_item',
    {
      type: 'function_call',
      namespace: 'collaboration',
      name: 'spawn_agent',
      call_id: callId,
      arguments: JSON.stringify({ task_name: 'parser_review', message })
    },
    '2026-12-03T03:10:36.782Z'
  )
}

function spawnOutput(callId: string, childId: string): string {
  return record('response_item', {
    type: 'function_call_output',
    call_id: callId,
    output: JSON.stringify({ agent_id: childId, task_name: AGENT_PATH })
  })
}

const received = record(
  'response_item',
  {
    type: 'agent_message',
    author: '/root',
    recipient: AGENT_PATH,
    content: [
      {
        type: 'input_text',
        text: `Message Type: NEW_TASK\nTask name: ${AGENT_PATH}\nSender: /root\nPayload:\n`
      },
      { type: 'encrypted_content', encrypted_content: 'not-readable-task-content' }
    ],
    internal_chat_message_metadata_passthrough: {
      content_item_metadata: [{ provenance: { type: 'tool', namespace: 'collaboration' } }]
    }
  },
  '2026-12-03T03:10:39.459Z'
)

it('recovers only the exact addressed spawn from named rollouts, never instructions or another child', async () => {
  const codexHome = await mkdtemp(join(tmpdir(), 'codex-assignment-'))
  roots.push(codexHome)
  const directory = join(codexHome, 'sessions', '2026', '12', '03')
  await mkdir(directory, { recursive: true })
  const childPath = join(directory, `rollout-2026-12-03T10-10-36-${CHILD}.jsonl`)
  const parentPath = join(directory, `rollout-2026-12-03T08-10-36-${PARENT}.jsonl`)
  const source = {
    subAgent: { thread_spawn: { parent_thread_id: PARENT, agent_path: AGENT_PATH } }
  }
  const metadata = new Map<string, Record<string, unknown>>([
    [CHILD, { id: CHILD, parentThreadId: PARENT, path: childPath, source }],
    [PARENT, { id: PARENT, path: parentPath }]
  ])
  const ownHeader = record('session_meta', {
    id: CHILD,
    timestamp: CREATED,
    source: { subagent: source.subAgent }
  })
  const parentHeader = record('session_meta', { id: PARENT })
  const developer = record('response_item', {
    type: 'message',
    role: 'developer',
    content: [
      { type: 'input_text', text: 'Inherited private instructions must never be displayed.' }
    ]
  })
  const followup = record('response_item', {
    type: 'function_call',
    name: 'followup_task',
    call_id: 'followup',
    arguments: JSON.stringify({
      target: AGENT_PATH,
      message: 'A later task is not the assignment.'
    })
  })
  const writeChild = (calls: readonly string[], envelope = received) =>
    writeFile(
      childPath,
      [ownHeader, parentHeader, developer, ...calls, envelope, followup, ''].join('\n')
    )
  const read = () =>
    readCodexSubagentAssignment({
      connection: {
        request: async (_method, params) => ({ thread: metadata.get(String(params?.threadId)) })
      },
      childThreadId: CHILD,
      parentThreadId: PARENT,
      codexHome,
      wslDistro: null,
      signal: new AbortController().signal
    })

  await writeChild([
    record('turn_context', { turn_id: 'parent-turn' }),
    spawn('launch'),
    spawnOutput('launch', CHILD)
  ])
  expect(await read()).toEqual({
    callId: 'launch',
    prompt: ASSIGNMENT,
    parentThreadId: PARENT,
    childThreadId: CHILD,
    parentTurnId: 'parent-turn'
  })
  await writeFile(join(codexHome, 'config.toml'), `sqlite_home = ${JSON.stringify(codexHome)}\n`)
  const index = new SyncDatabase(join(codexHome, 'state_5.sqlite'))
  index.exec('CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)')
  index.prepare('INSERT INTO threads VALUES(?,?)').run(CHILD, childPath)
  index.prepare('INSERT INTO threads VALUES(?,?)').run(PARENT, parentPath)
  index.close()
  expect(
    (
      await readIndexedCodexSubagentAssignment({
        childThreadId: CHILD,
        parentThreadId: PARENT,
        codexHome,
        wslDistro: null,
        signal: new AbortController().signal
      })
    )?.prompt
  ).toBe(ASSIGNMENT)
  const rig = await createRestTestRig()
  try {
    rig.adapter.acquire.mockImplementation(async ({ fence, spawnToken }) => ({
      launchAccount: { kind: 'untracked' as const },
      acquisitionGeneration: 'assignment-generation',
      process: { hostId: 'local', pid: 4242, processStartTimeMs: 1_700_000_000_000, spawnToken },
      link: {
        linkId: 'assignment-link',
        handle: codexProviderHandle(PARENT),
        origin: rig.store.getRecord(HOST_TEST_SESSION)?.providerHandleChain.length
          ? ('resumed' as const)
          : ('created' as const),
        mintedAtFence: fence,
        observedAt: rig.clock.now
      }
    }))
    const attached = await rig.host.attach(
      REST_TEST_CALLER,
      hostTestAttachParams(null, {
        accountHome: { variable: 'CODEX_HOME', path: codexHome },
        providerHandle: { kind: 'codex', threadId: PARENT }
      })
    )
    if (!attached.ok) {
      throw new Error('at-rest conversation refused')
    }
    await rig.host.sleepWorkspace(HOST_TEST_LOCATION.workspaceId)
    const conversation = await rig.host.conversation(HOST_TEST_SESSION)
    const identity = { provider: 'orca' as const, clientMessageId: 'assignment-roster' }
    await conversation.journal.appendItem(
      identity,
      {
        kind: 'message',
        role: 'system',
        blocks: [
          {
            type: 'subagent',
            id: CHILD,
            label: 'Parser review',
            state: 'completed',
            groupId: 'completed-turn'
          }
        ]
      },
      { fence: attached.fence, turnScope: { kind: 'thread' } }
    )
    const request = {
      sessionId: HOST_TEST_SESSION,
      agentId: CHILD,
      rosterItemId: agentJournalItemKey(identity)
    }
    expect(await rig.host.subagentAssignment(request, new AbortController().signal)).toBe(
      ASSIGNMENT
    )
    expect(
      await rig.host.subagentAssignment(
        { ...request, agentId: PARENT },
        new AbortController().signal
      )
    ).toBeNull()
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(
      history.page.items.some(
        ({ body }) =>
          body.kind === 'tool-call' &&
          body.name === 'spawn_agent' &&
          body.input !== null &&
          typeof body.input === 'object' &&
          'prompt' in body.input &&
          body.input.prompt === ASSIGNMENT
      )
    ).toBe(true)
    expect(rig.host.agentRunning(HOST_TEST_SESSION)).toBe(false)
  } finally {
    await rig.dispose()
  }

  await writeFile(
    parentPath,
    `${parentHeader}\n${spawn('parent-only')}\n${spawnOutput('parent-only', CHILD)}\n${' '.repeat(4 * 1024 * 1024)}\n`
  )
  await writeChild([])
  expect((await read())?.callId).toBe('parent-only')

  await writeChild([spawn('older', 'A different child with the same task name.'), spawn('newer')])
  await writeFile(parentPath, `${parentHeader}\n${spawn('newer')}\n`)
  expect(await read()).toBeNull()
  await writeChild([
    spawn('older', 'A different child with the same task name.'),
    spawnOutput('older', PARENT),
    spawn('newer'),
    spawnOutput('newer', CHILD)
  ])
  expect((await read())?.prompt).toBe(ASSIGNMENT)

  await writeFile(parentPath, `${parentHeader}\n`)
  await writeChild([spawn('launch')], received.replace('NEW_TASK', 'MESSAGE'))
  expect(await read()).toBeNull()
  await writeChild([])
  expect(await read()).toBeNull()
  await writeChild([spawn('launch')])
  metadata.set(CHILD, { id: CHILD, path: parentPath, source })
  expect(await read()).toBeNull()
  metadata.set(CHILD, {
    id: CHILD,
    path: childPath,
    source: { subAgent: { thread_spawn: { parent_thread_id: CHILD, agent_path: AGENT_PATH } } }
  })
  expect(await read()).toBeNull()
})

it('authorizes an exact child only through its saved naming row and preserves a nested parent', () => {
  const roster: AgentJournalRenderItem = {
    itemId: 'roster',
    sequence: 1,
    revision: 1,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'system',
      blocks: [
        { type: 'subagent', id: CHILD, label: 'Parser review', state: 'completed', groupId: 'turn' }
      ]
    }
  }
  expect(namedCodexSubagentParent(roster, CHILD, PARENT)).toBe(PARENT)
  expect(namedCodexSubagentParent({ ...roster, agentId: 'nested-parent' }, CHILD, PARENT)).toBe(
    'nested-parent'
  )
  expect(namedCodexSubagentParent(roster, PARENT, PARENT)).toBeNull()
  expect(namedCodexSubagentParent(null, CHILD, PARENT)).toBeNull()
})

it('keeps a started message alias through completion and the real journal-to-handoff projection', () => {
  const body = codexJournalItem(
    {
      type: 'collabAgentToolCall',
      id: 'launch',
      tool: 'spawnAgent',
      status: 'completed',
      prompt: ''
    },
    undefined,
    {
      type: 'collabAgentToolCall',
      id: 'launch',
      tool: 'spawnAgent',
      status: 'inProgress',
      receiverThreadIds: [CHILD],
      message: ASSIGNMENT
    }
  ).body
  if (!body) {
    throw new Error('spawn row missing')
  }
  const items = [{ itemId: 'launch', sequence: 1, revision: 1, observedAt: 1, body }]
  const conversation = projectStructuredItemsToNativeChat(items)
  expect(
    nativeChatSubagentHandoff({
      agentId: CHILD,
      journalItems: items,
      conversation,
      subagentRows: new Map()
    })
  ).toEqual({ prompt: ASSIGNMENT, reply: null, error: null })
})

it('requires exact child output when encrypted spawns hide competing assignments', () => {
  const envelope = {
    childThreadId: CHILD,
    parentThreadId: PARENT,
    agentPath: AGENT_PATH,
    parentPath: '/root',
    taskName: 'parser_review',
    createdAt: Date.parse(CREATED),
    assignedAt: Date.parse('2026-12-03T03:10:39.459Z')
  }
  const parent = record('session_meta', { id: PARENT })
  const encryptedSpawn = record('response_item', {
    type: 'function_call',
    namespace: 'collaboration',
    name: 'spawn_agent',
    call_id: 'encrypted-new',
    arguments: '{}',
    encrypted_function_args: ['unreadable-task-input']
  })
  const read = (...items: string[]) =>
    codexAssignmentFromParentCalls([parent, ...items].join('\n'), envelope, false)

  expect(read(spawn('earlier'), encryptedSpawn)).toEqual({ kind: 'missing' })
  expect(read(spawn('earlier'))).toEqual({ kind: 'missing' })
  expect(read(spawn('earlier'), spawnOutput('earlier', PARENT))).toEqual({ kind: 'missing' })
  expect(
    read(
      spawn('earlier'),
      record('response_item', {
        type: 'function_call_output',
        call_id: 'earlier',
        output: JSON.stringify({ task_name: AGENT_PATH })
      })
    )
  ).toEqual({ kind: 'missing' })
  expect(read(spawn('current'), spawnOutput('current', CHILD))).toMatchObject({
    kind: 'found',
    assignment: { callId: 'current', prompt: ASSIGNMENT, childThreadId: CHILD }
  })
  const encryptedArguments = record('response_item', {
    type: 'function_call',
    namespace: 'collaboration',
    name: 'spawn_agent',
    call_id: 'encrypted-current',
    arguments: JSON.stringify({ task_name: 'parser_review', message: ASSIGNMENT }),
    encrypted_function_args: ['unreadable-task-input']
  })
  expect(read(encryptedArguments, spawnOutput('encrypted-current', CHILD))).toEqual({
    kind: 'missing'
  })
})
