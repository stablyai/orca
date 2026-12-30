import { copyFile, stat, statfs, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { requireMove, withMoveGit, type MoveGit } from './move-git'
import {
  expireMoveRefs,
  moveRef,
  readMoveSnapshot,
  saveMoveArrival,
  saveMoveState,
  type MoveBundle
} from './move-record'
import { snapshot } from './move-snapshot'

const limit = 50 * 1024 * 1024

/** A null output is a trial. Only an actual move keeps the bundle and its safety ref. */
export function packMoveBundle(
  cwd: string,
  output: string | null,
  remote: string,
  id: string,
  signal?: AbortSignal
) {
  return withMoveGit(
    cwd,
    async (git) => {
      const ref = moveRef(id)
      const path = output ?? join(git.root, 'trial.bundle')
      requireMove(isAbsolute(path) && remote.length > 0 && !/[*?[\\]/.test(remote))
      await git.run(['check-ref-format', `refs/remotes/${remote}/HEAD`])
      const disk = await statfs(dirname(path))
      requireMove(disk.bavail * disk.bsize >= limit, 'disk')
      if (output) {
        await expireMoveRefs(git, id)
      }
      const state = await snapshot(git)
      const commit = await saveMoveState(git, id, state)
      try {
        await git.run(['bundle', 'create', path, ref, '--not', `--remotes=${remote}`])
        requireMove((await stat(path)).size <= limit, 'size')
        return { bundle: { id, commit }, state }
      } finally {
        if (!output) {
          await git.run(['update-ref', '--no-deref', '-d', ref, commit], { uncancellable: true })
        }
      }
    },
    signal
  )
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
  const cwd = join(git.root, 'check.git')
  const objects = resolve(git.cwd, await git.run(['rev-parse', '--git-path', 'objects']))
  requireMove(!/[\r\n]/.test(objects))
  const format = commit.length === 64 ? 'sha256' : 'sha1'
  await git.run(['init', '--bare', '--template=', `--object-format=${format}`, cwd])
  await writeFile(join(cwd, 'objects', 'info', 'alternates'), `${objects.replaceAll('\\', '/')}\n`)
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
