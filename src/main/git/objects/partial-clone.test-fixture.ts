import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export type PartialCloneFixture = {
  root: string
  /** The full repository the clone came from: every blob is local. */
  server: string
  clone: string
  baseOid: string
  headOid: string
  mergeBase: string
}

const COMMIT_CONFIG = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']

function git(cwd: string, ...args: string[]): string {
  // Why: the fixture itself must never lazy-fetch, so a setup mistake cannot spawn fetches.
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }
  }).trim()
}

/** A blob:none clone of two branches that both edit f.txt, so merging them needs blobs it lacks. */
export async function createPartialCloneFixture(): Promise<PartialCloneFixture> {
  const root = await mkdtemp(join(tmpdir(), 'orca-partial-clone-'))
  const server = join(root, 'server')
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', server])
  const commit = async (content: string, message: string): Promise<void> => {
    await writeFile(join(server, 'f.txt'), content)
    git(server, 'add', 'f.txt')
    git(server, ...COMMIT_CONFIG, 'commit', '-qm', message)
  }
  await commit('a\nb\nc\n', 'base')
  git(server, 'checkout', '-qb', 'feature')
  await commit('a\nFEATURE\nc\n', 'feature')
  git(server, 'checkout', '-q', 'main')
  await commit('a\nb\nMAIN\n', 'main')
  git(server, 'config', 'uploadpack.allowFilter', 'true')
  git(server, 'config', 'uploadpack.allowAnySHA1InWant', 'true')

  const clone = join(root, 'clone')
  execFileSync(
    'git',
    ['clone', '--quiet', '--filter=blob:none', '--no-checkout', pathToFileURL(server).href, clone],
    { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }
  )
  const baseOid = git(clone, 'rev-parse', 'origin/main')
  const headOid = git(clone, 'rev-parse', 'origin/feature')
  return {
    root,
    server,
    clone,
    baseOid,
    headOid,
    mergeBase: git(clone, 'merge-base', baseOid, headOid)
  }
}

/** A ref to an object the clone lacks, like refs left behind after their objects were pruned. */
export async function addDanglingRef(clone: string): Promise<void> {
  const refs = join(clone, '.git', 'refs', 'audit')
  await mkdir(refs, { recursive: true })
  await writeFile(join(refs, 'missing'), `${'1'.repeat(40)}\n`)
}

/** Pack files in the real store: a lazy fetch outside the quarantine scratch store adds one. */
export async function packFileCount(clone: string): Promise<number> {
  const names = await readdir(join(clone, '.git', 'objects', 'pack'))
  return names.filter((name) => name.endsWith('.pack')).length
}
