import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { MoveGitError, requireMove, withMoveGit, type MoveGit } from './move-git'
import {
  expireMoveRefs,
  moveRef,
  readMoveSnapshot,
  saveMoveArrival,
  saveMoveState,
  type MoveBundle
} from './move-record'
import { snapshot } from './move-snapshot'
import { readTreeBytes } from './move-space'

const limit = 50 * 1024 * 1024

/** `output` is a new file of the caller's own; `state` is what the workspace must still be at the lock. */
export function packMoveBundle(
  cwd: string,
  output: string,
  remote: string,
  id: string,
  signal?: AbortSignal
) {
  return withMoveGit(
    cwd,
    async (git) => {
      requireMove(isAbsolute(output))
      await expireMoveRefs(git, id)
      const packed = await pack(git, output, remote, id)
      return { ...packed, bytes: await readTreeBytes(git, packed.state.files) }
    },
    signal
  )
}

async function pack(git: MoveGit, output: string, remote: string, id: string, trial = false) {
  requireMove(remote.length > 0 && !/[*?[\\]/.test(remote))
  await git.run(['check-ref-format', `refs/remotes/${remote}/HEAD`])
  const disk = await statfs(dirname(output))
  requireMove(disk.bavail * disk.bsize >= limit, 'disk')
  let cwd: string | undefined
  if (trial) {
    cwd = await scratchRepository(git)
    git.objects = join(cwd, 'objects')
    const format = '--format=%(objectname) %(refname)'
    const known = await git.run(['for-each-ref', format, `refs/remotes/${remote}`])
    await writeFile(join(cwd, 'packed-refs'), known && `${known}\n`)
  }
  const state = await snapshot(git, trial)
  const commit = await saveMoveState(git, id, state, cwd)
  const range = [moveRef(id), '--not', `--remotes=${remote}`]
  await git.run(['bundle', 'create', output, ...range], { cwd })
  requireMove((await stat(output)).size <= limit, 'size')
  return { bundle: { id, commit }, state }
}

/** Only reads the project's objects; its own go away with `git.root`. */
async function scratchRepository(git: MoveGit) {
  const paths = await git.run(['rev-parse', '--show-object-format', '--git-path', 'objects'])
  const [format, objects, more] = paths.split(/\r?\n/)
  requireMove(objects && more === undefined)
  const cwd = join(git.root, 'scratch.git')
  const init = ['-c', 'init.defaultRefFormat=files', 'init', '--bare', '--template=']
  await git.run([...init, `--object-format=${format}`, cwd])
  const source = resolve(git.cwd, objects).replaceAll('\\', '/')
  await writeFile(join(cwd, 'objects', 'info', 'alternates'), `${source}\n`)
  return cwd
}

const ownTrials = randomUUID()

/** One Orca owns the folder, so whatever isn't this one's was left by one that is gone. */
export async function clearMoveTrials(folder: string) {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const left = (await readdir(folder)).filter((name) => !name.startsWith(ownTrials))
  const removals = left.map((name) => rm(join(folder, name), { recursive: true, force: true }))
  await Promise.allSettled(removals)
}

/** Packs a working chat's changes inside `folder` and keeps nothing; the project is only read. */
export async function tryMoveBundle(
  cwd: string,
  remote: string,
  folder: string,
  signal: AbortSignal
) {
  const run = (git: MoveGit) => pack(git, join(git.root, 'bundle'), remote, randomUUID(), true)
  const attempt = () => withMoveGit(cwd, run, signal, join(folder, `${ownTrials}-`))
  await attempt().catch((error) => {
    // The agent can remove a file while Git reads it.
    if (signal.aborted || !(error instanceof MoveGitError) || error.reason !== 'files') {
      throw error
    }
    return attempt()
  })
}

/** Checks the bundle in a scratch repository, then adds only the announced commit to the project. */
export async function receiveMoveBundle(
  git: MoveGit,
  path: string,
  { id, commit }: MoveBundle,
  previous: string
) {
  const ref = moveRef(id)
  requireMove(isFullGitObjectId(commit) && commit.trim() === commit)
  requireMove((await stat(path)).size <= limit, 'size')
  const bundle = join(git.root, 'move.bundle')
  await copyFile(path, bundle)
  requireMove((await git.run(['bundle', 'list-heads', bundle])) === `${commit} ${ref}`)
  const cwd = await scratchRepository(git)
  const fetch = [
    'fetch',
    '--no-tags',
    '--no-recurse-submodules',
    '--no-write-fetch-head',
    '--no-auto-maintenance'
  ]
  await git.run([...fetch, bundle, `${ref}:${ref}`], { cwd })
  const state = await readMoveSnapshot(git, commit, cwd)
  // Refuses names this computer can't have before the project changes.
  const index = join(git.root, 'check-index')
  await git.run(['read-tree', state.index], { cwd, index })
  await git.run(['read-tree', state.files], { cwd, index })
  await expireMoveRefs(git, id)
  await git.run([...fetch, cwd, ref])
  return { state, arrival: await saveMoveArrival(git, { id, commit }, state.files, previous) }
}
