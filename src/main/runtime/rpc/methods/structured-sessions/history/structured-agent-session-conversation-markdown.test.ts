import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { prepareLegacyTranscriptImport } from '../../../../../native-chat/agent-session-journal/history-import/journal-legacy-import'
import type { JournalItemLinkageVisitor } from '../../../../../native-chat/agent-session-journal/journal-store-contracts'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  SESSION,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'

const id = '00000000-0000-4000-8000-000000000123'
let root: string | undefined

afterEach(async () => {
  clearStructuredHostStub()
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})

it('recovers the evicted active OMP prefix and appends live journal messages only after verifying the source', async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-markdown-'))
  const dir = join(root, 'sessions', 'bucket')
  await mkdir(dir, { recursive: true })
  const file = join(dir, `${id}.jsonl`)
  const message = (key: string, parentId: string | null, role: string, content: string) => ({
    type: 'message',
    id: key,
    parentId,
    message: { role, content }
  })
  const initial = ['first', 'abandoned'].map((text, i) =>
    message(text, i ? 'first' : null, i ? 'assistant' : 'user', text)
  )
  const large = 'x'.repeat(1024 * 1024)
  const chain = Array.from({ length: 18 }, (_, i) =>
    message(String(i), i ? String(i - 1) : 'first', 'assistant', large)
  )
  const rows = [{ type: 'session', version: 3, id, cwd: root }, ...initial, ...chain]
  await writeFile(file, rows.map((row) => JSON.stringify(row)).join('\n'))
  const prepared = await prepareLegacyTranscriptImport({
    agent: 'omp',
    sessionId: id,
    options: { filePath: file }
  })
  if (!prepared.ok) {
    throw new Error(prepared.error)
  }
  expect(prepared.items.length).toBeLessThan(initial.length + chain.length)
  const items: AgentJournalRenderItem[] = prepared.items.map(({ identity, body }, i) => ({
    itemId: agentJournalItemKey(identity),
    body,
    sequence: i,
    observedAt: i,
    revision: 1
  }))
  const tail = '  **final**\n\n```ts\n  const a = 1\n```'
  items.push({
    itemId: 'live',
    sequence: items.length,
    observedAt: 0,
    revision: 1,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: tail }] }
  })
  const record = agentSessionRecordFixture({
    sessionId: SESSION,
    provider: 'omp',
    launchDirectory: root,
    accountHome: { variable: 'PI_CODING_AGENT_DIR', path: root },
    providerHandleChain: [
      {
        handle: { transport: 'acp', agent: 'omp', nativeId: id },
        linkId: 'source',
        origin: 'adopted',
        mintedAtFence: 1,
        observedAt: 0
      }
    ]
  })
  const host = hostStub()
  Object.assign(host.deps, { resolveLaunchEnv: async () => ({ OMP_CODING_AGENT_DIR: root }) })
  Object.assign(host.deps.store, { getRecord: () => record })
  setStructuredAgentSessionHost(
    Object.assign(host, {
      journalReads: async () => ({
        cursor: async () => ({ epoch: 'epoch', sequence: items.length }),
        historyOrigin: async () => null,
        itemFence: async (key: string) => (key === 'live' ? 1 : 0),
        visitItems: async (_filter: unknown, visit: JournalItemLinkageVisitor) => {
          for (const item of items) {
            visit(item.itemId, item.sequence, item.body, item, item)
          }
        }
      })
    })
  )
  const read = () =>
    call('agentSession.conversationMarkdown', { sessionId: SESSION }, STRUCTURED_CLIENT)
  const expected = [
    '## User\n\nfirst',
    ...chain.map(() => `## Assistant\n\n${large}`),
    `## User\n\n${tail}`
  ].join('\n\n')
  const result = await read()
  if (!result.ok) {
    throw new Error(JSON.stringify(result.error))
  }
  expect(result.result === expected).toBe(true)
  const duplicate = join(dir, `second_${id}.jsonl`)
  await writeFile(
    duplicate,
    rows
      .map((row) => JSON.stringify(row))
      .join('\n')
      .replace('"content":"first"', '"content":"other"')
  )
  await expect(read()).resolves.toMatchObject({
    ok: false,
    error: { message: 'The full conversation is unavailable.' }
  })
  await rm(duplicate)
  record.providerSwitchedAtFence = 2
  record.provider = 'codex'
  record.providerHandleChain = []
  await expect(read()).resolves.toMatchObject({
    ok: false,
    error: { message: 'The full conversation is unavailable.' }
  })
  await rm(file)
  await expect(read()).resolves.toMatchObject({
    ok: false,
    error: { message: 'The full conversation is unavailable.' }
  })
})
