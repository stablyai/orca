import { randomUUID } from 'node:crypto'
import { copyFile, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { requireMove, withMoveGit, type MoveGit } from './move-git'
import { snapshot, type MoveState } from './move-snapshot'

const limit = 50 * 1024 * 1024
const prefix = 'refs/orca/moves/'
const refPattern = /^refs\/orca\/moves\/(\d{13})-[a-f0-9-]{36}\/(files|index)$/
export type MoveBundle = MoveState & { id: string; commit: string }

async function expireBackups(git: MoveGit) {
  const refs = await git.run(['for-each-ref', '--format=%(refname) %(objectname)', prefix])
  const deletes = []
  for (const line of refs.split('\n')) {
    const [ref, oid] = line.split(' ')
    const time = refPattern.exec(ref)?.[1]
    if (time && Number(time) < Date.now() - 7 * 86400000) {
      deletes.push(`delete ${ref} ${oid}\n`)
    }
  }
  if (deletes.length) {
    await git.run(['update-ref', '--no-deref', '--stdin'], { stdin: deletes.join('') })
  }
}

export async function saveMoveState(git: MoveGit, state: MoveState) {
  const id = `${Date.now()}-${randomUUID()}`
  const commit = await git.run([
    'commit-tree',
    state.files,
    '-p',
    state.head,
    '-m',
    'Workspace snapshot'
  ])
  const ref = prefix + id
  await git.run(['update-ref', '--no-deref', '--stdin'], {
    stdin: `create ${ref}/files ${commit}\ncreate ${ref}/index ${state.index}\n`
  })
  return { ...state, id, commit }
}

export function packMoveBundle(cwd: string, output: string, remote: string) {
  return withMoveGit(cwd, async (git) => {
    requireMove(isAbsolute(output) && remote.length > 0 && !/[*?[\\]/.test(remote))
    await git.run(['check-ref-format', `refs/remotes/${remote}/HEAD`])
    await expireBackups(git)
    const info = await saveMoveState(git, await snapshot(git))
    const ref = prefix + info.id
    await git.run([
      'bundle',
      'create',
      output,
      `${ref}/files`,
      `${ref}/index`,
      '--not',
      `--remotes=${remote}`
    ])
    requireMove((await stat(output)).size <= limit, 'size')
    return info
  })
}

export async function receiveMoveBundle(git: MoveGit, path: string, info: MoveBundle) {
  const ref = prefix + info.id
  requireMove(
    refPattern.test(`${ref}/files`) &&
      [info.head, info.commit, info.index, info.files].every(
        (id) => isFullGitObjectId(id) && id.trim() === id
      )
  )
  requireMove(!info.branch.startsWith('-') && info.branch !== 'HEAD')
  await git.run(['check-ref-format', `refs/heads/${info.branch}`])
  requireMove((await stat(path)).size <= limit, 'size')
  const bundle = join(git.root, 'move.bundle')
  await copyFile(path, bundle)
  const expected = [`${info.commit} ${ref}/files`, `${info.index} ${ref}/index`]
  const actual = await git.run(['bundle', 'list-heads', bundle])
  requireMove(actual.split(/\r?\n/).sort().join('\n') === expected.sort().join('\n'))
  const cwd = join(git.root, 'check.git')
  const objects = resolve(git.cwd, await git.run(['rev-parse', '--git-path', 'objects']))
  requireMove(!/[\r\n]/.test(objects))
  await git.run([
    'init',
    '--bare',
    '--template=',
    ...(info.head.length === 64 ? ['--object-format=sha256'] : []),
    cwd
  ])
  await writeFile(join(cwd, 'objects', 'info', 'alternates'), `${objects.replaceAll('\\', '/')}\n`)
  const fetch = [
    '-c',
    'fetch.fsckObjects=true',
    '-c',
    'fetch.writeCommitGraph=false',
    'fetch',
    '--no-tags',
    '--no-recurse-submodules',
    '--no-write-fetch-head',
    '--no-auto-maintenance'
  ]
  const refs = [`${ref}/files:${ref}/files`, `${ref}/index:${ref}/index`]
  await git.run([...fetch, bundle, ...refs], { cwd })
  const shape = await git.run(['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    cwd,
    stdin: `${info.commit}\n${info.index}\n${info.head}\n`
  })
  requireMove(shape === `${info.commit} commit\n${info.index} tree\n${info.head} commit`)
  requireMove(
    (await git.run(['log', '-1', '--no-show-signature', '--format=%T %P', info.commit], {
      cwd
    })) === `${info.files} ${info.head}`
  )
  await expireBackups(git)
  await git.run([...fetch, cwd, ...refs])
}
