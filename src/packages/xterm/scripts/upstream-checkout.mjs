import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'

const FETCH_TIMEOUT_MS = 300_000

export const PACKAGE_DIR = dirname(import.meta.dirname)

export function readUpstream() {
  return JSON.parse(readFileSync(join(PACKAGE_DIR, 'upstream.json'), 'utf8'))
}

export async function git(args, cwd) {
  const result = await runProcess({ program: 'git', args, cwd, timeoutMs: FETCH_TIMEOUT_MS })
  if (result.code !== 0) {
    throw new Error(`git ${args[0]} failed:\n${result.stderr}`)
  }
  return result.stdout
}

/** Checks out each commit as `directory/<name>`, sharing one shallow repository. */
export async function checkOutUpstream(directory, repository, commits) {
  const bare = join(directory, 'repository')
  mkdirSync(bare, { recursive: true })
  await git(['init', '--quiet', '--bare'], bare)
  const checkouts = {}
  for (const [name, commit] of Object.entries(commits)) {
    await git(['fetch', '--quiet', '--depth=1', repository, commit], bare)
    checkouts[name] = join(directory, name)
    // Exact upstream bytes, whatever the user's line-ending settings are.
    await git(
      [
        '-c',
        'core.autocrlf=false',
        'worktree',
        'add',
        '--quiet',
        '--detach',
        checkouts[name],
        commit
      ],
      bare
    )
  }
  return checkouts
}
