import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { decodeAdoptedReplacementItems } from './journal-adopted-source-witness'
import { claudeImportSnapshotDirectory } from './journal-claude-import-snapshot'
import { prepareClaudeImport, type PreparedClaudeImport } from './journal-claude-import-worker'
import { claudeImportTestEntries } from './journal-claude-import-worker-bundle.test-fixture'

export const sessionId = '036bbe91-0be6-4ad5-b63d-b247ec7298ae'
export const timestamp = '2026-11-20T10:00:01.000Z'
const cwd = '/workspace'

export function row(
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

export const u = row('u', null)
export const a = row('a', 'u', 'assistant')
export function stopHookFeedback(uuid: string, parentUuid: string, text: string) {
  return row(uuid, parentUuid, 'user', {
    isMeta: true,
    message: {
      role: 'user',
      content: [{ type: 'text', text: `Stop hook feedback:\n${text}` }]
    }
  })
}

export const next = row('next', 'a')
export const hidden = row('hidden', null, 'user', { isSidechain: true })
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

export const claudeImportSelectionCases = [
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
]

export function decodedItems(prepared: PreparedClaudeImport) {
  return decodeAdoptedReplacementItems([], prepared.encodedItems)
}

export function ids(prepared: PreparedClaudeImport) {
  return decodedItems(prepared).map(({ identity }) =>
    identity.provider === 'claude'
      ? identity.uuid
      : identity.provider === 'legacy'
        ? identity.recordId
        : ''
  )
}

export function setupClaudeImportFixture(closeJournal?: () => Promise<void>) {
  let root: string
  let source: string
  let directory: string
  let workers: PreparedClaudeImport[]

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
    await closeJournal?.()
    await rm(root, { recursive: true, force: true })
  })

  async function prepare(rows?: readonly unknown[], workspaceCwd = cwd) {
    if (rows) {
      await writeFile(source, `${rows.map((entry) => JSON.stringify(entry)).join('\n')}\n`)
    }
    const prepared = await prepareClaudeImport(
      {
        directory,
        path: source,
        sessionId,
        source: { workspaceCwd, providerSessionId: sessionId }
      },
      undefined,
      claudeImportTestEntries()
    )
    workers.push(prepared)
    return prepared
  }

  async function snapshotRoots() {
    return (await readdir(directory).catch(() => [])).filter((name) => name.startsWith('import-'))
  }

  return {
    get root() {
      return root
    },
    get source() {
      return source
    },
    get directory() {
      return directory
    },
    prepare,
    snapshotRoots
  }
}
