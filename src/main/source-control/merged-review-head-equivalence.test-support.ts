import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type ReviewFixtureRepo = {
  root: string
  git: (args: string[]) => string
  commit: (files: Record<string, string>, message: string) => Promise<string>
  remove: () => Promise<void>
}

/** A repo with one base commit on main: feature.txt "before", other.txt "one". */
export async function createReviewFixtureRepo(): Promise<ReviewFixtureRepo> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-merged-review-equivalence-')))
  const git = (args: string[]) =>
    execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
      cwd: root,
      stdio: 'pipe',
      encoding: 'utf8'
    }).trim()
  const commit = async (files: Record<string, string>, message: string) => {
    for (const [path, content] of Object.entries(files)) {
      await writeFile(join(root, path), content)
      git(['add', path])
    }
    git(['commit', '-qm', message])
    return git(['rev-parse', 'HEAD'])
  }
  git(['init', '-q', '-b', 'main'])
  git(['config', 'user.name', 'Orca Test'])
  git(['config', 'user.email', 'orca@example.invalid'])
  await commit({ 'feature.txt': 'before\n', 'other.txt': 'one\n' }, 'base')
  return { root, git, commit, remove: () => rm(root, { recursive: true, force: true }) }
}

/** Local work sits on the older base; the review was rebuilt on a newer main (e.g. via the API). */
export async function squashMergedReviewOnNewerBase(
  repo: ReviewFixtureRepo,
  localFiles: Record<string, string>,
  mainFiles: Record<string, string> = { 'other.txt': 'two\n' }
): Promise<{ head: string; reviewHead: string }> {
  const { git, commit } = repo
  git(['checkout', '-qb', 'work'])
  const head = await commit(localFiles, 'local change')
  git(['checkout', '-q', 'main'])
  await commit(mainFiles, 'main change')
  git(['checkout', '-qb', 'review'])
  const reviewHead = await commit({ 'feature.txt': 'after\n' }, 'review change on newer base')
  git(['checkout', '-q', 'main'])
  const squash = await commit({ 'feature.txt': 'after\n' }, 'squash merge')
  git(['update-ref', 'refs/remotes/origin/main', squash])
  return { head, reviewHead }
}

/**
 * A merge driver that ignores both sides and copies an untracked working-tree file, so any
 * merge-tree that runs it can reproduce a local tree holding content the review never had.
 */
export async function configureWorkingTreeMergeDriver(
  repo: ReviewFixtureRepo,
  content: string
): Promise<void> {
  const source = join(repo.root, 'driver-source.txt')
  await writeFile(source, content)
  await writeFile(join(repo.root, '.git', 'info', 'attributes'), '* merge=worktree-copy\n')
  repo.git(['config', 'merge.worktree-copy.driver', `cat '${source}' > %A`])
}

/** merge.renormalize set to the given value, with a clean filter that ignores its input. */
export async function configureRenormalizingCleanFilter(
  repo: ReviewFixtureRepo,
  content: string,
  renormalize: string
): Promise<void> {
  const source = join(repo.root, 'filter-source.txt')
  await writeFile(source, content)
  await writeFile(
    join(repo.root, '.git', 'info', 'attributes'),
    'feature.txt filter=worktree-copy\n'
  )
  repo.git(['config', 'filter.worktree-copy.clean', `cat '${source}'`])
  repo.git(['config', 'merge.renormalize', renormalize])
}
