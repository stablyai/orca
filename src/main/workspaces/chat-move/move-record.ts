import { CHECKPOINT_IDENTITY_ENV } from '../../native-chat/checkpoints/git/git-checkpoint-env'
import { requireMove, type MoveGit } from './move-git'
import type { MoveState } from './move-snapshot'

const prefix = 'refs/orca/moves/'
const idPattern = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/

/** `id` is a random UUID naming one move on both computers. */
export type MoveBundle = { id: string; commit: string }

/** Saved once an arrival is complete, and kept: a chat can wait long for its answer. */
export type FinishedMove = {
  commit: string
  /** The branch it arrived on. */
  branch: string
  path: string
  /** Files whose executable flag or link this computer can't show. */
  plainFiles: string[]
}

export function moveRef(id: string) {
  requireMove(idPattern.test(id))
  return prefix + id
}

/** Drops week-old snapshots by this computer's clock; a finished move has no parent and stays. */
export async function expireMoveRefs(git: MoveGit, current: string) {
  const format = '%(refname) %(objectname) %(committeremail) %(committerdate:unix) %(parent)'
  const refs = await git.run(['for-each-ref', `--format=${format}`, prefix])
  const owner = `<${CHECKPOINT_IDENTITY_ENV.GIT_COMMITTER_EMAIL}>`
  const deletes = refs.split(/\r?\n/).flatMap((line) => {
    const [ref, oid, email, time, parent] = line.split(' ')
    const id = ref.slice(prefix.length)
    const ours = idPattern.test(id) && id !== current && email === owner
    const expired = parent && Number(time) < Date.now() / 1000 - 7 * 86400
    return ours && expired ? [`delete ${ref} ${oid}\n`] : []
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
export async function saveMoveState(git: MoveGit, id: string, state: MoveState, cwd?: string) {
  const { head, branch, intent } = state
  const staged = await commit(git, state.index, head, { branch, intent })
  const oid = await commit(git, state.files, staged, 'Workspace snapshot')
  await git.run(['update-ref', '--no-deref', moveRef(id), oid], { cwd })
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

export async function readMoveSnapshot(git: MoveGit, oid: string, cwd: string) {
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

/** Keeps a received snapshot from Git's clean-up, dated by this computer. */
export async function saveMoveArrival(
  git: MoveGit,
  { id, commit: snapshot }: MoveBundle,
  tree: string,
  previous: string
) {
  const oid = await commit(git, tree, snapshot, 'Workspace arrival')
  await git.run(['update-ref', '--no-deref', moveRef(id), oid, previous])
  return oid
}

/** Null while the ref holds a snapshot. */
export async function readFinishedMove(git: MoveGit, oid: string): Promise<FinishedMove | null> {
  const { message } = await readCommit(git, oid)
  return typeof message.path === 'string' ? message : null
}

export async function saveFinishedMove(
  git: MoveGit,
  id: string,
  move: FinishedMove,
  previous: string
) {
  const oid = await commit(git, await git.run(['mktree'], { stdin: '' }), null, move)
  await git.run(['update-ref', '--no-deref', moveRef(id), oid, previous])
}
