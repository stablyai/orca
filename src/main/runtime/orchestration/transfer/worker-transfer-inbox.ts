import { appendFile, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, relative, isAbsolute } from 'node:path'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { OrchestrationError } from '../orchestration-error'
import { INBOX_DIR } from '../../../../shared/orchestration/transfer/worker-transfer-contract'
import { unpackFiles } from './worker-transfer-files'

/** Unpacks received files into `<base>/<inbox>/<label>/<seq>`; a worktree target also keeps the
 *  inbox out of its `git status`. Returns the folder the files landed in. */
export async function landInInbox(input: {
  base: string
  inWorktree: boolean
  label: string
  seq: number
  archive: string
  dir: string
  files: string[]
}): Promise<string> {
  const inboxRoot = input.inWorktree ? join(input.base, INBOX_DIR) : join(input.base, 'inbox')
  const dest = join(inboxRoot, input.label, String(input.seq))
  if (
    await stat(dest).then(
      () => true,
      () => false
    )
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      `${dest} exists already. No effects were applied.`,
      {
        effectsApplied: false
      }
    )
  }
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
  // A symlinked .orca or inbox in the worktree would carry the files elsewhere.
  const rel = relative(input.base, await realpath(dirname(dest)))
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new OrchestrationError(
      'path_refused',
      `The inbox ${dirname(dest)} resolves outside the worktree. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  await unpackFiles(input.archive, input.dir, dest, input.files)
  if (input.inWorktree) {
    await excludeInbox(input.base)
  }
  return dest
}

/** Keeps the inbox out of the worker's `git status`, so it is never committed by accident. */
async function excludeInbox(worktree: string): Promise<void> {
  const out = await gitExecFileAsync(['rev-parse', '--git-path', 'info/exclude'], {
    cwd: worktree
  }).catch(() => null)
  if (!out) {
    return
  }
  const raw = String(out.stdout).trim()
  const path = isAbsolute(raw) ? raw : join(worktree, raw)
  const line = `/${INBOX_DIR}/`
  const current = await readFile(path, 'utf8').catch(() => '')
  if (!current.split('\n').includes(line)) {
    await mkdir(dirname(path), { recursive: true })
    await appendFile(path, `${current === '' || current.endsWith('\n') ? '' : '\n'}${line}\n`)
  }
}
