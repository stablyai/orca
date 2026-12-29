import { randomUUID } from 'node:crypto'
import { CHECKPOINT_IDENTITY_ENV } from '../../native-chat/checkpoints/git-checkpoint-env'
import { requireMove, type MoveGit } from './move-git'
import type { MoveState } from './move-snapshot'

const prefix = 'refs/orca/moves/'
const idPattern = /^(\d{13})-[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/

/** Names one move on both computers; chosen before either writes anything. */
export type MoveBundle = { id: string; commit: string }

/** Where an arriving move went. Saved before anything is made there, so a repeat continues it. */
export type MovePlace = {
  commit: string
  head: string
  branch: string
  path: string
  done?: boolean
  /** Files whose executable flag or link this computer can't show. */
  plainFiles?: string[]
}

export function createMoveId() {
  return `${Date.now()}-${randomUUID()}`
}

export function moveRef(id: string) {
  requireMove(idPattern.test(id))
  return prefix + id
}

export async function expireMoveRefs(git: MoveGit) {
  const refs = await git.run([
    'for-each-ref',
    '--format=%(refname) %(objectname) %(objecttype) %(committeremail)',
    prefix
  ])
  const owner = `<${CHECKPOINT_IDENTITY_ENV.GIT_COMMITTER_EMAIL}>`
  const deletes = refs.split(/\r?\n/).flatMap((line) => {
    const [ref, oid, type, email] = line.split(' ')
    const time = Number(idPattern.exec(ref.slice(prefix.length))?.[1])
    const expired = time < Date.now() - 7 * 86400000 && type === 'commit' && email === owner
    return expired ? [`delete ${ref} ${oid}\n`] : []
  })
  if (deletes.length) {
    await git.run(['update-ref', '--no-deref', '--stdin'], { stdin: deletes.join('') })
  }
}

function commit(git: MoveGit, tree: string, parent: string | null, message: unknown) {
  return git.run(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-F', '-'], {
    stdin: `${JSON.stringify(message)}\n`
  })
}

/** The staged tree on top of HEAD, the files on top of that. */
export async function saveMoveState(git: MoveGit, id: string, state: MoveState) {
  const { head, branch, intent } = state
  const staged = await commit(git, state.index, head, { branch, intent })
  const oid = await commit(git, state.files, staged, 'Workspace snapshot')
  await git.run(['update-ref', '--no-deref', moveRef(id), oid])
  return oid
}

async function readCommit(git: MoveGit, oid: string, cwd?: string) {
  const raw = await git.run(['cat-file', 'commit', oid], { cwd })
  const end = raw.indexOf('\n\n')
  const lines = raw.slice(0, end).split('\n')
  const parents = lines.filter((line) => line.startsWith('parent '))
  return {
    tree: lines[0].slice('tree '.length),
    parent: parents.length === 1 ? parents[0].slice('parent '.length) : null,
    message: JSON.parse(raw.slice(end + 2))
  }
}

export async function readMoveSnapshot(git: MoveGit, oid: string, cwd?: string) {
  const files = await readCommit(git, oid, cwd)
  requireMove(files.parent)
  const staged = await readCommit(git, files.parent, cwd)
  requireMove(staged.parent)
  const { branch, intent } = staged.message
  requireMove(typeof branch === 'string' && !branch.startsWith('-') && branch !== 'HEAD')
  requireMove(Array.isArray(intent) && intent.every((path) => typeof path === 'string'))
  await git.run(['check-ref-format', `refs/heads/${branch}`])
  return { head: staged.parent, branch, index: staged.tree, files: files.tree, intent }
}

/** Null while the ref still holds the snapshot itself. */
export async function readMovePlace(git: MoveGit, oid: string): Promise<MovePlace | null> {
  const { message } = await readCommit(git, oid)
  return typeof message.path === 'string' ? message : null
}

/** Keeps the snapshot alive until the move is done; only one writer can replace `previous`. */
export async function saveMovePlace(git: MoveGit, id: string, place: MovePlace, previous: string) {
  const tree = await git.run(['mktree'], { stdin: '' })
  const oid = await commit(git, tree, place.done ? null : place.commit, place)
  await git.run(['update-ref', '--no-deref', moveRef(id), oid, previous])
  return oid
}
