// @orca-isolated-worker -- The suite owns its preparation worker and SDK child.
import { build } from 'esbuild'
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  unlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import {
  ORCAD_BUNDLE_PLUGINS,
  ORCAD_COMMONJS_MODULE_OPTIONS,
  ORCAD_EXTERNAL_MODULES
} from '../../../../../config/scripts/orcad-distribution/server-bundle/orcad-entry-build.mjs'
import { JournalSqlDatabase } from '../database/journal-sql-database'
import { SqlAgentSessionJournal } from '../journal-sql-store'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../journal-sql-worker-bundle.test-fixture'
import Database from '../../../sqlite/sync-database'
import { journalDomainDatabasePath } from '../database/journal-host-database'
import { claudeImportSnapshotDirectory } from './journal-claude-import-snapshot'
import { prepareClaudeImport, type PreparedClaudeImport } from './journal-claude-import-worker'

const sessionId = '036bbe91-0be6-4ad5-b63d-b247ec7298ae'
const timestamp = '2026-11-20T10:00:01.000Z'
const cwd = '/workspace'
let bundle: string
let root: string
let source: string
let directory: string
let workers: PreparedClaudeImport[]
let database: JournalSqlDatabase | undefined
let journal: SqlAgentSessionJournal | undefined

beforeAll(async () => {
  bundle = await mkdtemp(join(tmpdir(), 'orca-claude-history-worker-'))
  const entryRoot = 'src/main/native-chat/agent-session-journal/history-import'
  await build({
    ...ORCAD_COMMONJS_MODULE_OPTIONS,
    entryPoints: [
      resolve(entryRoot, 'journal-claude-import-worker-entry.ts'),
      resolve(entryRoot, 'journal-claude-selection-entry.ts')
    ],
    outdir: bundle,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ORCAD_EXTERNAL_MODULES,
    plugins: [
      {
        name: 'installed-sdk',
        setup(plugin) {
          plugin.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({
            path: import.meta.resolve('@anthropic-ai/claude-agent-sdk'),
            external: true
          }))
        }
      },
      ...ORCAD_BUNDLE_PLUGINS
    ]
  })
})

afterAll(async () => {
  await rm(bundle, { recursive: true, force: true })
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-history-'))
  const project = join(root, '-workspace')
  await mkdir(project)
  source = join(project, `${sessionId}.jsonl`)
  directory = claudeImportSnapshotDirectory(root)
  workers = []
})
afterEach(async () => {
  await Promise.all(workers.map((worker) => worker.close()))
  await journal?.close()
  await database?.close()
  journal = undefined
  database = undefined
  await rm(root, { recursive: true, force: true })
})

function row(
  uuid: string | number | undefined,
  parentUuid: string | null,
  type = 'user',
  fields: Record<string, unknown> = {}
) {
  return {
    uuid,
    parentUuid,
    type,
    sessionId,
    cwd,
    timestamp,
    message: {
      id: uuid,
      role: type,
      content: [{ type: 'text', text: uuid === '' ? 'uuid-less turn' : String(uuid) }]
    },
    ...fields
  }
}
const u = row('u', null)
const a = row('a', 'u', 'assistant')
const next = row('next', 'a')
const hidden = row('hidden', null, 'user', { isSidechain: true })
const queue = row('queue', 'a', 'attachment', {
  attachment: { type: 'queued_command', prompt: 'queued', commandMode: 'prompt' }
})
const compact = row('boundary', 'a', 'system', {
  subtype: 'compact_boundary',
  compactMetadata: { trigger: 'auto', preTokens: 50 }
})
const summary = row('summary', 'boundary', 'user', { isCompactSummary: true, isMeta: true })
const recap = row('recap', 'a', 'system', {
  subtype: 'local_command',
  commandRun: { command: 'recap' },
  content: '<local-command-stdout>recapped history</local-command-stdout>'
})
const tool = row('edit', 'u', 'assistant', {
  message: {
    id: 'shared',
    role: 'assistant',
    content: [{ type: 'tool_use', id: 'tool', name: 'Edit', input: {} }]
  }
})
const result = row('result', 'edit', 'user', {
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'result' }]
  },
  toolUseResult: {
    structuredPatch: [
      { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] }
    ]
  }
})

async function prepare(
  rows?: readonly unknown[],
  options: { signal?: AbortSignal; selection?: string; precompactFlag?: string } = {}
) {
  if (rows) {
    await writeFile(source, rows.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
  }
  const prepared = await prepareClaudeImport(
    {
      directory,
      path: source,
      sessionId,
      precompactFlag: options.precompactFlag,
      source: { workspaceCwd: cwd, providerSessionId: sessionId }
    },
    options.signal,
    {
      worker: join(bundle, 'journal-claude-import-worker-entry.js'),
      selection: options.selection ?? join(bundle, 'journal-claude-selection-entry.js')
    }
  )
  workers.push(prepared)
  return prepared
}

function ids(prepared: PreparedClaudeImport) {
  return prepared.items.map(({ identity }) =>
    identity.provider === 'claude'
      ? identity.uuid
      : identity.provider === 'legacy'
        ? identity.recordId
        : ''
  )
}

it.each([
  {
    name: 'hidden anchor',
    rows: [u, row('hidden', 'u', 'assistant', { isSidechain: true }), row('tip', 'hidden')],
    selected: ['u', 'tip']
  },
  { name: 'original branch', rows: [u, hidden], selected: ['u'] },
  { name: 'new branch', rows: [u, row('branch', null)], selected: ['branch'] },
  {
    name: 'quiet turn',
    rows: [
      u,
      row('quiet', 'u', 'assistant', {
        closesQuietTurn: true,
        message: { role: 'assistant', content: [{ type: 'text', text: 'No response requested.' }] }
      })
    ],
    selected: ['u']
  },
  {
    name: 'built-in fallback',
    rows: [row('u', 's'), row('s', 'u', 'system'), row('p', 'u', 'progress')],
    selected: ['u']
  },
  {
    name: 'duplicate',
    rows: [u, a, { ...a, timestamp: '2026-11-20T10:00:02.000Z' }, next],
    selected: ['u', 'a', 'next']
  },
  {
    name: 'F1',
    rows: [u, a, row(undefined, 'a'), row(undefined, null, 'assistant'), next],
    selected: ['u', 'a', 'next']
  },
  {
    name: 'F2',
    rows: [u, a, row('', 'a'), row('', null, 'assistant'), next],
    selected: ['u', 'a', 'next']
  },
  { name: 'empty UUID leaf', rows: [u, a, row('', 'a')], selected: ['u', 'a', '#2'] },
  { name: 'non-string UUID', rows: [u, a, row(3, 'a')], selected: ['u', 'a'] },
  {
    name: 'parent of empty UUID',
    rows: [u, row('', 'u'), row('orphan', '')],
    selected: ['orphan']
  },
  {
    name: 'parent of missing UUID',
    rows: [u, row(undefined, 'u'), row('orphan', 'missing')],
    selected: ['orphan']
  },
  {
    name: 'queued attachment without UUID',
    rows: [u, a, { ...queue, uuid: undefined }],
    selected: ['u', 'a']
  },
  {
    name: 'tool records without UUIDs',
    rows: [u, a, { ...tool, uuid: undefined }, { ...result, uuid: undefined }, next],
    selected: ['u', 'a', 'next']
  },
  {
    name: 'compaction rows without UUIDs',
    rows: [u, a, { ...compact, uuid: undefined }, { ...summary, uuid: undefined }, next],
    selected: ['u', 'a', 'next']
  },
  {
    name: 'local command without UUID',
    rows: [
      u,
      a,
      row(undefined, 'a', 'user', {
        message: { role: 'user', content: '<command-name>/cost</command-name>' }
      })
    ],
    selected: ['u', 'a']
  },
  {
    name: 'recap row without UUID',
    rows: [u, a, { ...recap, uuid: undefined }],
    selected: ['u', 'a']
  },
  { name: 'trailing queue', rows: [u, a, queue], selected: ['u', 'a', 'queue'] },
  {
    name: 'trailing recap',
    rows: [u, a, recap],
    selected: ['u', 'a']
  },
  {
    name: 'recap on the selected chain',
    rows: [u, a, recap, row('after', 'recap')],
    selected: ['u', 'a', 'recap', 'after']
  },
  {
    name: 'compaction',
    rows: [u, a, compact, summary, row('after', 'summary')],
    selected: ['u', 'a', 'after']
  },
  {
    name: 'precompact cutoff',
    rows: [
      u,
      a,
      { type: 'padding', data: 'x'.repeat(5_242_880) },
      compact,
      summary,
      row('after', 'summary')
    ],
    selected: ['after']
  },
  {
    name: 'tool forks',
    rows: [
      u,
      tool,
      row('parallel', 'u', 'assistant', { message: { ...a.message, id: 'shared' } }),
      result,
      row('after', 'result')
    ],
    selected: ['u', 'edit', 'parallel', 'result', 'after']
  }
])(
  'projects the selected history for $name',
  async ({ rows, selected, name }) => {
    const prepared = await prepare(rows)
    expect(ids(prepared)).toEqual(selected)
    if (name === 'duplicate') {
      expect(prepared.items[1]?.observedAt).toBe(1795168802000)
    } else if (name === 'trailing queue') {
      expect(prepared.items.at(-1)?.body).toMatchObject({
        blocks: [{ type: 'text', text: 'queued' }]
      })
    } else if (name === 'tool forks') {
      expect(prepared.items.at(-2)?.body).toMatchObject({
        blocks: [{ type: 'tool-result', editPatch: { hunks: [{ lines: ['-old', '+new'] }] } }]
      })
    }
  },
  30_000
)

it('keeps the normalized voice turn at the end of an unterminated transcript', async () => {
  const voice = row('voice', 'a', 'system', {
    subtype: 'voice_call_talk',
    content: 'spoken prompt',
    origin: { kind: 'voice-call' }
  })
  await writeFile(source, [u, a, voice].map((entry) => JSON.stringify(entry)).join('\n'))
  const prepared = await prepare()
  expect(ids(prepared)).toEqual(['u', 'a', 'voice'])
  expect(prepared.items.at(-1)?.body).toMatchObject({
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'spoken prompt' }]
  })
})

it('uses selected host tool blocks from the last snapshot record', async () => {
  const invocation = row('a', 'u', 'assistant', {
    hostHiddenToolUseIds: ['parent-tool'],
    message: {
      ...a.message,
      content: [
        ...a.message.content,
        { type: 'tool_use', id: 'parent-tool', name: 'Agent', input: {} }
      ]
    }
  })
  const host = {
    type: 'host-row',
    rowUuid: 'host',
    ranByToolUseId: 'parent-tool',
    timestamp,
    block: { type: 'tool_use', id: 'child-tool', name: 'Read', input: {} }
  }
  await writeFile(source, [u, invocation, host].map((entry) => JSON.stringify(entry)).join('\n'))
  const prepared = await prepare()
  expect(ids(prepared)).toEqual(['u', 'a', 'host'])
  expect(prepared.items[1]?.body).toMatchObject({ blocks: [{ type: 'text', text: 'a' }] })
  expect(prepared.items[2]?.body).toMatchObject({
    kind: 'tool-call',
    callId: 'child-tool',
    name: 'Read'
  })
})

it('keeps a validated compaction notice when selected rows have no displayable message', async () => {
  const prepared = await prepare([
    { ...compact, parentUuid: null },
    { ...summary, isMeta: false }
  ])
  expect(ids(prepared)).toEqual(['boundary'])
  expect(prepared.items[0]?.body).toEqual({
    kind: 'status',
    text: 'Context compacted',
    presentation: 'compaction'
  })
})

it('uses the provider precompact flag in the isolated SDK process', async () => {
  const prepared = await prepare(
    [
      u,
      a,
      { type: 'padding', data: 'x'.repeat(5_242_880) },
      compact,
      summary,
      row('after', 'summary')
    ],
    { precompactFlag: '1' }
  )
  expect(ids(prepared)).toEqual(['u', 'a', 'after'])
})

it('returns unavailable for the selected empty chain and for an isolated loader failure', async () => {
  await expect(prepare([u, hidden, row('terminal', 'hidden', 'system')])).rejects.toThrow(
    'could not be read'
  )
  await expect(prepare([u], { selection: join(bundle, 'missing.js') })).rejects.toThrow(
    'could not be read'
  )
  expect(await readdir(directory)).toEqual([])
  expect(await readFile(source, 'utf8')).toBe(JSON.stringify(u) + '\n')
})

it.each([false, true])(
  're-hashes the same handle after a timestamp-restored rewrite (append=%s)',
  async (append) => {
    const saved = [u, hidden].map((entry) => JSON.stringify(entry)).join('\n') + '\n'
    const stamp = new Date('2026-11-20T10:00:01.000Z')
    await writeFile(source, saved)
    await utimes(source, stamp, stamp)
    const prepared = await prepare()
    expect(ids(prepared)).toEqual(['u'])
    await writeFile(source, saved.replace('"text":"hidden"', '"text":"edited"'))
    await utimes(source, stamp, stamp)
    if (append) {
      await appendFile(source, JSON.stringify(a) + '\n')
    }
    await expect(prepared.prove()).rejects.toMatchObject({
      code: 'ERR_ORCA_ADOPTED_SOURCE_CHANGED'
    })
    await prepared.close()
    expect(await readdir(directory)).toHaveLength(1)
  }
)

it('removes redundant copies on settlement and preserves unproved crash leftovers', async () => {
  const complete = await prepare([u])
  await complete.prove()
  await complete.close()
  expect(await readdir(directory)).toEqual([])

  const controller = new AbortController()
  const cancelled = await prepare([u], { signal: controller.signal })
  controller.abort()
  await expect(cancelled.prove()).rejects.toMatchObject({ name: 'AbortError' })
  await cancelled.close()
  expect(await readdir(directory)).toEqual([])

  const partial = join(directory, 'import-ABCDEF', 'projects', '-workspace', sessionId + '.jsonl')
  await mkdir(join(directory, 'import-ABCDEF', 'projects', '-workspace'), { recursive: true })
  await writeFile(partial, '{"type":"user"')
  await mkdir(join(directory, 'import-EMPTY0', 'projects', '-workspace'), { recursive: true })
  await mkdir(join(root, 'import-OUTSID'))
  const completeCrash = join(directory, 'import-CRASH0', 'projects', '-workspace')
  await mkdir(completeCrash, { recursive: true })
  await writeFile(join(completeCrash, sessionId + '.jsonl'), JSON.stringify(u) + '\n')
  database = await JournalSqlDatabase.open(root, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: (error) => {
      throw error
    }
  })
  expect((await readdir(directory)).sort()).toEqual(['import-ABCDEF', 'import-CRASH0'])
  expect(await readFile(partial, 'utf8')).toBe('{"type":"user"')
  expect(await readdir(root)).toContain('import-OUTSID')
})

it('keeps the full oversized newest item and still refuses an oversized raw record', async () => {
  database = await JournalSqlDatabase.open(root, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: (error) => {
      throw error
    }
  })
  journal = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: 'adopted',
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'claude',
      providerHandle: { kind: 'claude', sessionId, leafUuid: null }
    }
  })
  const blocks = 621_372
  const raw =
    '{"type":"assistant","uuid":"newest","parentUuid":null,"sessionId":"' +
    sessionId +
    '","cwd":"/probe","message":{"content":[' +
    '"x",'.repeat(blocks - 1) +
    '"xx"]},"probePadding":"' +
    'p'.repeat(14_291_564) +
    '"}'
  expect(Buffer.byteLength(raw)).toBe(16_777_215)
  await writeFile(source, raw + '\n')
  const prepared = await prepareClaudeImport(
    {
      directory,
      path: source,
      sessionId,
      source: { workspaceCwd: '/probe', providerSessionId: sessionId }
    },
    undefined,
    {
      worker: join(bundle, 'journal-claude-import-worker-entry.js'),
      selection: join(bundle, 'journal-claude-selection-entry.js')
    }
  )
  workers.push(prepared)
  expect(prepared.items).toHaveLength(1)
  expect(Buffer.byteLength(JSON.stringify(prepared.items[0]))).toBe(16_777_217)
  await journal.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: 1,
    items: prepared.items,
    adoptedHistory: {
      witness: await prepared.prove(),
      cursor: journal.cursor(),
      cancelled: new Int32Array(new SharedArrayBuffer(4))
    }
  })
  const stored = new Database(journalDomainDatabasePath(root), { readonly: true })
  try {
    const payload = JSON.parse(
      String(
        stored.prepare('SELECT payload_json FROM journal_items WHERE session_id=?').get('adopted')
          ?.payload_json
      )
    )
    expect(payload.body.blocks).toHaveLength(blocks)
    expect(payload.body.blocks.at(-1)).toEqual({ type: 'text', text: 'xx' })
  } finally {
    stored.close()
  }
  const frame = await journal.history({ direction: 'tail', limit: 20 })
  expect(frame.result.page.items[0]?.body).toMatchObject({
    kind: 'status',
    presentation: 'history-item-too-large',
    text: 'This part of the chat was too large to show.'
  })
  await writeFile(source, raw.slice(0, -2) + 'pp"}\n')
  await expect(prepare()).rejects.toThrow('Session transcript record exceeds 16777216 byte limit')
}, 120_000)

it.each(['replace', 'unlink', 'rewrite', 'append before proof', 'append'] as const)(
  'checks the proved pathname inside the writer: %s',
  async (mutation) => {
    database = await JournalSqlDatabase.open(root, {
      writerPath: journalSqlWorkerPath(),
      readerPath: journalSqlReaderPath(),
      onMaintenanceError: (error) => {
        throw error
      }
    })
    journal = await SqlAgentSessionJournal.open({
      database,
      identity: {
        sessionId: 'adopted',
        workspaceId: 'workspace',
        hostId: 'local',
        agent: 'claude',
        providerHandle: { kind: 'claude', sessionId, leafUuid: null }
      }
    })
    const prepared = await prepare([u])
    if (mutation === 'append before proof') {
      await appendFile(source, JSON.stringify(a) + '\n')
    }
    const witness = await prepared.prove()
    const cursor = journal.cursor()
    const bytes = JSON.stringify(u) + '\n'
    if (mutation === 'replace') {
      await rename(source, source + '.previous')
      await writeFile(source, bytes)
    } else if (mutation === 'unlink') {
      await unlink(source)
    } else if (mutation === 'rewrite') {
      await writeFile(source, bytes.replace('"text":"u"', '"text":"z"'))
      await utimes(source, new Date('2026-11-20'), new Date('2026-11-20'))
    } else if (mutation === 'append') {
      await appendFile(source, JSON.stringify(a) + '\n')
    }
    const write = journal.write({
      kind: 'epoch-replace',
      reason: 'legacy_import',
      fence: 1,
      items: prepared.items,
      adoptedHistory: { witness, cursor, cancelled: new Int32Array(new SharedArrayBuffer(4)) }
    })
    if (mutation === 'append' || mutation === 'append before proof') {
      await write
      const frame = await journal.history({ direction: 'tail', limit: 20 })
      expect(frame.result.page.items.map(({ itemId }) => itemId)).toEqual([`claude:${sessionId}:u`])
    } else {
      await expect(write).rejects.toMatchObject({ code: 'ERR_ORCA_ADOPTED_SOURCE_CHANGED' })
      expect(journal.cursor()).toEqual(cursor)
    }
  },
  30_000
)
