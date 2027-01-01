import { watchDirectoryEntries } from '../../filesystem/directory-entry-watch'
import { isApplying } from './apply-commit'
import { git } from './git-commands'
import type { Job } from './update-state'

const SETTLE_MS = 300

async function isFinished({ folder, headBefore }: Job): Promise<boolean> {
  try {
    return (
      !(await isApplying(folder)) &&
      (await git(folder, ['rev-parse', 'HEAD'])) !== headBefore &&
      (await git(folder, ['status', '--porcelain'])) === ''
    )
  } catch {
    return false
  }
}

function watchGitFolder(folder: string, names: string[], onSettled: () => void): () => void {
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let closeWatch: (() => void) | undefined
  const changed = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => !closed && onSettled(), SETTLE_MS)
    timer.unref()
  }
  void git(folder, ['rev-parse', '--absolute-git-dir'])
    .then((gitFolder) => {
      if (!closed) {
        const watch = watchDirectoryEntries(gitFolder, names, changed, () =>
          // Continue and Switch on the card check for themselves.
          console.warn('[keep-changes] Could not watch', folder)
        )
        closeWatch = watch.close
        void watch.ready.then(changed)
      }
    })
    .catch((error: unknown) => console.warn('[keep-changes] No Git folder to watch:', error))
  return () => {
    closed = true
    clearTimeout(timer)
    closeWatch?.()
  }
}

/** Calls back once someone has finished the stopped commit in the update's folder. */
export function watchConflict(job: Job, onFinished: () => void): () => void {
  let closed = false
  const close = watchGitFolder(job.folder, ['CHERRY_PICK_HEAD', 'index', 'HEAD'], () => {
    void isFinished(job).then((finished) => finished && !closed && onFinished())
  })
  return () => {
    closed = true
    close()
  }
}

/** Calls back when the user may have committed, since every commit rewrites the index or HEAD. */
export function watchCommits(job: Job, onCommit: () => void): () => void {
  return watchGitFolder(job.checkout, ['index', 'HEAD', 'ORIG_HEAD', 'COMMIT_EDITMSG'], onCommit)
}
