import { createHash } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { EngineError } from '../../contracts'
import type { HerdrExec } from './herdr-cli'

async function canonical(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path))
}

export async function isInside(parent: string, child: string): Promise<boolean> {
  const path = relative(await canonical(parent), await canonical(child))
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

/** The checkout that has the ticket branch, made with plain git when there is none. */
export async function ticketWorktree(
  exec: HerdrExec,
  input: {
    repo: string
    directory: string
    slug: string
    branch: string
    remote: string
    baseBranch: string | undefined
  }
): Promise<{ path: string; existed: boolean }> {
  const { repo, branch, remote } = input
  const git = (...args: string[]) => exec('git', args, repo)
  const has = async (ref: string) => (await git('rev-parse', '--verify', '--quiet', ref)).code === 0

  const listed = await git('worktree', 'list', '--porcelain')
  if (listed.code !== 0) {
    throw new EngineError('invalid', 'the project repository could not be read')
  }
  const blocks = listed.stdout.split(/\r?\n\r?\n/).map((block) => block.split(/\r?\n/))
  const found = blocks
    .find((lines) => lines.includes(`branch refs/heads/${branch}`))
    ?.find((line) => line.startsWith('worktree '))
    ?.slice('worktree '.length)
  if (found) {
    // git lists the project's own checkout too, and an agent must not work there.
    if (await isInside(found, repo)) {
      throw new EngineError('invalid', 'the ticket branch is checked out in the project itself')
    }
    return { path: found, existed: true }
  }

  const repoKey = createHash('sha256').update(repo).digest('hex').slice(0, 8)
  const path = join(input.directory, `${input.slug}-${repoKey}`)
  await mkdir(input.directory, { recursive: true, mode: 0o700 })
  // Offline is fine: the refs already here are used.
  await git('fetch', remote)
  let target = [path, branch]
  if (!(await has(`refs/heads/${branch}`))) {
    let base = input.baseBranch ?? 'HEAD'
    // A pushed ticket branch wins over the default branch, even over a configured base.
    if (await has(`refs/remotes/${remote}/${branch}`)) {
      base = `refs/remotes/${remote}/${branch}`
    } else if (!input.baseBranch && (await has(`refs/remotes/${remote}/HEAD`))) {
      base = `refs/remotes/${remote}/HEAD`
    }
    target = ['--no-track', '-b', branch, path, base]
  }
  if ((await git('worktree', 'add', ...target)).code !== 0) {
    throw new EngineError('invalid', 'the ticket worktree could not be created')
  }
  return { path, existed: false }
}
