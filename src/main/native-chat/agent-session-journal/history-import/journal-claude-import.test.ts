import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  truncate,
  unlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { JournalSqlDatabase } from '../database/journal-sql-database'
import { SqlAgentSessionJournal } from '../journal-sql-store'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../journal-sql-worker-bundle.test-fixture'
import {
  claudeImportSnapshotDirectory,
  reclaimClaudeImportSnapshots
} from './journal-claude-import-snapshot'
import { decodeAdoptedReplacementItems } from './journal-adopted-source-witness'
import {
  admitClaudeImportActive,
  admitClaudeImportInstall,
  admitClaudeImportPreparation
} from './journal-claude-import-admission'
import { prepareClaudeImport, type PreparedClaudeImport } from './journal-claude-import-worker'
import { claudeImportTestEntries } from './journal-claude-import-worker-bundle.test-fixture'
import { assertAdoptedSourceWitness } from '../journal-domain-adopted-witness'

const sessionId = '036bbe91-0be6-4ad5-b63d-b247ec7298ae'
const timestamp = '2026-11-20T10:00:01.000Z'
const cwd = '/workspace'
let root: string
let source: string
let directory: string
let workers: PreparedClaudeImport[]
let database: JournalSqlDatabase | undefined
let openedJournal: SqlAgentSessionJournal | undefined

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-history-'))
  const project = join(root, '-workspace')
  await mkdir(project)
  source = join(project, `${sessionId}.jsonl`)
  directory = claudeImportSnapshotDirectory(root)
  workers = []
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(workers.map((worker) => worker.close()))
  await openedJournal?.close()
  await database?.close()
  openedJournal = undefined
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
const compact = {
  type: 'system',
  subtype: 'compact_boundary',
  uuid: 'boundary',
  parentUuid: 'a',
  sessionId,
  cwd,
  timestamp,
  compactMetadata: { trigger: 'auto', preTokens: 50 }
}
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
    await writeFile(source, `${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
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
    claudeImportTestEntries(options.selection)
  )
  workers.push(prepared)
  return prepared
}

function decodedItems(prepared: PreparedClaudeImport) {
  return decodeAdoptedReplacementItems([], prepared.encodedItems)
}

function ids(prepared: PreparedClaudeImport) {
  return decodedItems(prepared).map(({ identity }) =>
    identity.provider === 'claude'
      ? identity.uuid
      : identity.provider === 'legacy'
        ? identity.recordId
        : ''
  )
}

async function snapshotRoots() {
  return (await readdir(directory).catch(() => [])).filter((name) => name.startsWith('import-'))
}

async function openAdoptedJournal() {
  database = await JournalSqlDatabase.open(root, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: (error) => {
      throw error
    }
  })
  openedJournal = await SqlAgentSessionJournal.open({
    database,
    identity: {
      sessionId: 'adopted',
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'claude',
      providerHandle: { agent: 'claude', transport: 'claude-sdk', nativeId: sessionId }
    }
  })
  return openedJournal
}

// Spawns real child + SDK worker across 23 oracle cases, including a >5 MiB precompact fixture.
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
  { name: 'trailing recap', rows: [u, a, recap], selected: ['u', 'a'] },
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
    const items = decodedItems(prepared)
    expect(ids(prepared)).toEqual(selected)
    if (name === 'duplicate') {
      expect(items[1]?.observedAt).toBe(1795168802000)
    } else if (name === 'trailing queue') {
      expect(items.at(-1)?.body).toMatchObject({
        blocks: [{ type: 'text', text: 'queued' }]
      })
    } else if (name === 'tool forks') {
      expect(items.at(-2)?.body).toMatchObject({
        blocks: [{ type: 'tool-result', editPatch: { hunks: [{ lines: ['-old', '+new'] }] } }]
      })
    }
  },
  30_000
)

it('retains on-branch Stop-hook feedback once between assistant and retry', async () => {
  const feedback = row('feedback', 'a', 'user', {
    isMeta: true,
    message: {
      role: 'user',
      content: [{ type: 'text', text: 'Stop hook feedback:\nFix failing tests before stopping.' }]
    }
  })
  const retry = row('retry', 'feedback', 'assistant')
  const prepared = await prepare([u, a, feedback, retry])
  const items = decodedItems(prepared)
  expect(ids(prepared)).toEqual(['u', 'a', 'feedback', 'retry'])
  expect(items[2]?.body).toEqual({
    kind: 'message',
    role: 'system',
    blocks: [
      {
        type: 'text',
        text: 'Stop hook feedback: Fix failing tests before stopping.',
        presentation: 'hook-sent-back',
        tone: 'warning'
      }
    ]
  })
})

it('excludes off-branch Stop-hook feedback and unrelated isMeta user rows', async () => {
  const offBranchAssistant = row('off-a', 'u', 'assistant')
  const offBranchFeedback = row('off-feedback', 'off-a', 'user', {
    isMeta: true,
    message: {
      role: 'user',
      content: [{ type: 'text', text: 'Stop hook feedback:\nAbandoned branch warning.' }]
    }
  })
  const offBranchRetry = row('off-retry', 'off-feedback', 'assistant')
  const deadEndFeedback = row('dead-end-feedback', 'a', 'user', {
    isMeta: true,
    message: {
      role: 'user',
      content: [{ type: 'text', text: 'Stop hook feedback:\nDead-end branch warning.' }]
    }
  })
  const unrelatedMeta = row('meta-note', 'a', 'user', {
    isMeta: true,
    message: {
      role: 'user',
      content: [{ type: 'text', text: 'Unrelated meta caveat.' }]
    }
  })
  const retry = row('retry', 'meta-note', 'assistant')
  const prepared = await prepare([
    u,
    offBranchAssistant,
    offBranchFeedback,
    offBranchRetry,
    a,
    deadEndFeedback,
    unrelatedMeta,
    retry
  ])
  expect(ids(prepared)).toEqual(['u', 'a', 'retry'])
})

it('keeps the normalized voice turn at the end of an unterminated transcript', async () => {
  const voice = row('voice', 'a', 'system', {
    subtype: 'voice_call_talk',
    content: 'spoken prompt',
    origin: { kind: 'voice-call' }
  })
  await writeFile(source, [u, a, voice].map((entry) => JSON.stringify(entry)).join('\n'))
  const prepared = await prepare()
  const items = decodedItems(prepared)
  expect(ids(prepared)).toEqual(['u', 'a', 'voice'])
  expect(items.at(-1)?.body).toMatchObject({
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
  const items = decodedItems(prepared)
  expect(ids(prepared)).toEqual(['u', 'a', 'host'])
  expect(items[1]?.body).toMatchObject({ blocks: [{ type: 'text', text: 'a' }] })
  expect(items[2]?.body).toMatchObject({
    kind: 'tool-call',
    callId: 'child-tool',
    name: 'Read'
  })
})

it('refuses Q2 empty selection and cleans up its snapshot', async () => {
  await expect(prepare([u, hidden, row('sys', 'hidden', 'system')])).rejects.toThrow(
    'The saved conversation could not be read.'
  )
  expect(await snapshotRoots()).toEqual([])
})

// Sends a full 16 MiB keep-one item through the child, SDK worker, and file-backed SQLite writer.
it('keeps the full keep-one oversized item and refuses raw-over without leaking snapshots', async () => {
  const blocks = 621_372
  const content = Array.from({ length: blocks - 1 }, () => 'x')
  content.push('xx')
  const keepOne = JSON.stringify({
    type: 'assistant',
    uuid: 'newest',
    parentUuid: null,
    sessionId,
    cwd: '/probe',
    message: { content },
    probePadding: 'p'.repeat(14_291_564)
  })
  expect(Buffer.byteLength(keepOne)).toBe(16_777_215)
  await writeFile(source, `${keepOne}\n`)
  const prepared = await prepareClaudeImport(
    {
      directory,
      path: source,
      sessionId,
      source: { workspaceCwd: '/probe', providerSessionId: sessionId }
    },
    undefined,
    claudeImportTestEntries()
  )
  workers.push(prepared)
  const items = decodedItems(prepared)
  expect(items).toHaveLength(1)
  expect(Buffer.byteLength(JSON.stringify(items[0]))).toBeGreaterThan(16 * 1024 * 1024)
  const journal = await openAdoptedJournal()
  await journal.write({
    kind: 'epoch-replace',
    reason: 'legacy_import',
    fence: 1,
    items: [],
    encodedItems: prepared.encodedItems,
    adoptedHistory: {
      witness: await prepared.prove(),
      cursor: journal.cursor(),
      cancelled: new Int32Array(new SharedArrayBuffer(4))
    }
  })
  await prepared.close()
  expect(await snapshotRoots()).toEqual([])

  const rawOver = JSON.stringify({
    type: 'assistant',
    uuid: 'newest',
    parentUuid: null,
    sessionId,
    cwd: '/probe',
    message: { content },
    probePadding: 'p'.repeat(14_291_566)
  })
  expect(Buffer.byteLength(rawOver)).toBe(16_777_217)
  await writeFile(source, `${rawOver}\n`)
  await expect(
    prepareClaudeImport(
      {
        directory,
        path: source,
        sessionId,
        source: { workspaceCwd: '/probe', providerSessionId: sessionId }
      },
      undefined,
      claudeImportTestEntries()
    )
  ).rejects.toThrow('Session transcript record exceeds 16777216 byte limit')
  expect(await snapshotRoots()).toEqual([])
}, 60_000)

it('removes proved snapshot after busy append between prove and close', async () => {
  const prepared = await prepare([u, a])
  const witness = await prepared.prove()
  expect(witness.path).toBe(source)
  await appendFile(source, `${JSON.stringify(next)}\n`)
  await prepared.close()
  expect(await snapshotRoots()).toEqual([])
})

it('retains proved snapshot if source is rewritten in place between prove and close', async () => {
  const original = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  await writeFile(source, original)
  const prepared = await prepare()
  await prepared.prove()
  await writeFile(source, original.replace('"text":"a"', '"text":"z"'))
  await prepared.close()
  expect(await snapshotRoots()).toHaveLength(1)
})

it('rejects same-size mtime-restored rewrite and rewrite+append before prove', async () => {
  const original = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  await writeFile(source, original)
  const fixedTime = new Date('2026-11-20T10:00:00.000Z')
  await utimes(source, fixedTime, fixedTime)
  const prepared = await prepare()
  await writeFile(source, original.replace('"text":"a"', '"text":"b"'))
  await utimes(source, fixedTime, fixedTime)
  await expect(prepared.prove()).rejects.toMatchObject({ code: 'ERR_ORCA_ADOPTED_SOURCE_CHANGED' })
  await prepared.close()
})

it('validates final pathname witness against replace, unlink, rewrite, and append', async () => {
  const prepared = await prepare([u, a])
  const witness = await prepared.prove()
  assertAdoptedSourceWitness(witness)

  await appendFile(source, `${JSON.stringify(next)}\n`)
  assertAdoptedSourceWitness(witness)

  const replaced = join(root, '-workspace', 'replacement.jsonl')
  await writeFile(replaced, `${JSON.stringify(u)}\n`)
  await rename(replaced, source)
  expect(() => assertAdoptedSourceWitness(witness)).toThrow()

  await unlink(source)
  expect(() => assertAdoptedSourceWitness(witness)).toThrow()
  await prepared.close()
})

it('reclaims verified crash-left snapshots on startup while preserving sole copies', async () => {
  const content = `${[u, a].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  await writeFile(source, content)
  await mkdir(directory, { recursive: true })

  // 1. Empty crash root -> removed
  const emptyRoot = join(directory, 'import-Empty1')
  await mkdir(join(emptyRoot, 'projects', '-workspace'), { recursive: true })

  // 2. Verified partial crash copy (source still covers its prefix) -> removed
  const verifiedRoot = join(directory, 'import-Verif1')
  const verifiedRel = join('projects', '-workspace', `${sessionId}.jsonl`)
  await mkdir(join(verifiedRoot, 'projects', '-workspace'), { recursive: true })
  await writeFile(join(verifiedRoot, verifiedRel), content.slice(0, 64))
  await writeFile(
    join(verifiedRoot, 'meta.json'),
    JSON.stringify({ version: 1, sourcePath: source, snapshotRelPath: verifiedRel })
  )

  // 3. Sole-copy crash snapshot (source vanished/truncated) -> preserved
  const soleRoot = join(directory, 'import-Sole01')
  const missingSource = join(root, '-workspace', 'deleted.jsonl')
  const soleRel = join('projects', '-workspace', `${sessionId}.jsonl`)
  await mkdir(join(soleRoot, 'projects', '-workspace'), { recursive: true })
  await writeFile(join(soleRoot, soleRel), content)
  await writeFile(
    join(soleRoot, 'meta.json'),
    JSON.stringify({ version: 1, sourcePath: missingSource, snapshotRelPath: soleRel })
  )

  // 4. Unrelated directory -> untouched
  const unrelated = join(directory, 'keep-me')
  await mkdir(unrelated)

  await reclaimClaudeImportSnapshots(
    directory,
    Number.MAX_SAFE_INTEGER,
    new AbortController().signal
  )

  const remaining = (await readdir(directory)).sort()
  expect(remaining).toEqual(['import-Sole01', 'keep-me'])

  // If the original is truncated below snapshot size, preserve it too.
  await writeFile(missingSource, content)
  await truncate(missingSource, 10)
  await reclaimClaudeImportSnapshots(
    directory,
    Number.MAX_SAFE_INTEGER,
    new AbortController().signal
  )
  expect((await readdir(directory)).sort()).toEqual(['import-Sole01', 'keep-me'])
})

it('serializes concurrent preparations, bounds retained imports to two, and aborts queued waiters', async () => {
  const releaseFirst = await admitClaudeImportPreparation()
  const controller = new AbortController()
  const queued = admitClaudeImportPreparation(controller.signal)
  let secondGranted = false
  const second = admitClaudeImportPreparation().then((release) => {
    secondGranted = true
    return release
  })
  controller.abort(new Error('cancelled while queued'))
  await expect(queued).rejects.toThrow('cancelled while queued')
  expect(secondGranted).toBe(false)
  releaseFirst()
  const releaseSecond = await second
  expect(secondGranted).toBe(true)
  releaseSecond()

  const activeOne = await admitClaudeImportActive()
  const activeTwo = await admitClaudeImportActive()
  let thirdAdmitted = false
  const thirdPromise = admitClaudeImportActive().then((release) => {
    thirdAdmitted = true
    return release
  })
  await Promise.resolve()
  expect(thirdAdmitted).toBe(false)
  activeOne()
  const activeThree = await thirdPromise
  expect(thirdAdmitted).toBe(true)
  activeTwo()
  activeThree()
})

it('completes three concurrent imports without deadlocking when one retries on source change', async () => {
  // Reproduces the 3-way cycle: A and B hold active permits, C waits, A releases install before recapture.
  const completed: string[] = []
  const run = async (id: string, failOnce: boolean) => {
    let releaseActive = await admitClaudeImportActive()
    let retry = failOnce
    try {
      while (true) {
        const releaseInstall = await admitClaudeImportInstall()
        let needsRetry = false
        try {
          if (retry) {
            retry = false
            needsRetry = true
          } else {
            completed.push(id)
            return
          }
        } finally {
          releaseInstall()
        }
        if (needsRetry) {
          releaseActive()
          releaseActive = await admitClaudeImportActive()
        }
      }
    } finally {
      releaseActive()
    }
  }
  await Promise.all([run('A', true), run('B', false), run('C', false)])
  expect(completed.sort()).toEqual(['A', 'B', 'C'])
})
