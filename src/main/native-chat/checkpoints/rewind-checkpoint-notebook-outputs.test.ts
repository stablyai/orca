import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { RewindCheckpointService } from './rewind-checkpoint-service'
import { sqliteCheckpointStorage } from './rewind-checkpoint-sqlite-storage.test-fixture'

installRealWorkerThreadChildProcesses()

const cleanups: (() => unknown)[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

const notebook = (source: string, id: string, output?: string) =>
  `${JSON.stringify({ id, source, outputs: output ? [{ text: output }] : [] })}\n`

/** Like nbstripout, which renames cells too. */
const STRIP = `sed -e 's/"outputs":.*]/"outputs":[]/' -e 's/"id":"[^"]*"/"id":"0"/'`

/** Rewinds after the agent changed a notebook from `before` to `after` and deleted `.gitattributes`. */
async function rewindNotebook(input: {
  clean?: string
  attributes?: string
  before: string
  after: string
}) {
  vi.stubEnv('GIT_CONFIG_GLOBAL', process.platform === 'win32' ? 'NUL' : '/dev/null')
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  const repo = await mkdtemp(path.join(tmpdir(), 'orca-rewind-notebook-'))
  cleanups.push(() => rm(repo, { recursive: true, force: true, maxRetries: 5 }))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: repo
    })
  const file = path.join(repo, 'lab', 'run.ipynb')
  git('init', '-q', '-b', 'main')
  if (input.clean) {
    git('config', 'filter.strip.clean', input.clean)
    git('config', 'filter.strip.smudge', 'cat')
  }
  await mkdir(path.dirname(file))
  await writeFile(
    path.join(repo, '.gitattributes'),
    `*.ipynb filter=strip ${input.attributes ?? ''}\n`
  )
  await writeFile(file, input.before)
  git('add', '.')
  git('commit', '-q', '-m', 'initial')
  const { db, storage } = sqliteCheckpointStorage()
  cleanups.push(() => db.close())
  const logger = { info: () => {}, warn: () => {}, error: () => {} }
  const service = new RewindCheckpointService(storage, logger)
  const chat = { sessionId: 'chat', itemId: 'message' }
  await service.captureTurnBaseline({ ...chat, cwd: repo, wslDistro: null })
  await writeFile(file, input.after)
  await rm(path.join(repo, '.gitattributes'))
  const outcome = await service.restoreForRewind({
    ...chat,
    operationId: 'rewind',
    isWorkspaceBusy: async () => false
  })
  const backups = (await readdir(path.join(repo, '.git'))).filter((name) =>
    name.startsWith('orca-rewind-backup-')
  )
  return { repo, file, outcome, backups, text: await readFile(file, 'utf8') }
}

it.each(['', 'text eol=crlf'])(
  'keeps the replaced notebook when Git did not store its outputs (attributes: %s)',
  async (attributes) => {
    const after = notebook('agent', 'b2', '42')
    const { repo, file, outcome, text } = await rewindNotebook({
      clean: STRIP,
      attributes,
      before: notebook('mine', 'a1', '42'),
      after
    })
    expect(text.trimEnd()).toBe(notebook('mine', '0').trimEnd())
    if (outcome.ok || !outcome.partlyRestored) {
      throw new Error('expected a partly restored outcome with a backup')
    }
    const { folder, backupDir } = outcome.partlyRestored
    expect(folder).toBe(repo)
    const files = (await readFile(path.join(backupDir, 'files.txt'), 'utf8')).trim().split('\n')
    const [name] = files.find((line) => line.endsWith(file))!.split(': ')
    expect(await readFile(path.join(backupDir, name!), 'utf8')).toBe(after)
  }
)

it.each([
  ['the filter only renames cells', STRIP, notebook('agent', 'b2'), ''],
  ['the filter is not installed', undefined, notebook('agent', 'b2', '42'), ''],
  ['the filter is for other files', STRIP, notebook('agent', 'b2', '42'), '-filter']
])('reports a full restore when %s', async (_case, clean, after, attributes) => {
  const before = notebook('mine', 'a1')
  const restored = await rewindNotebook({ clean, attributes, before, after })
  expect(restored.outcome).toEqual({ ok: true })
  expect(restored.backups).toEqual([])
  expect(restored.text).toBe(notebook('mine', clean && !attributes ? '0' : 'a1'))
})
