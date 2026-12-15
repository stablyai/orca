import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { publishableBranchNameTaken, resolveUniqueBranchName } from './branch-rename'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
}

// A clone whose origin has a fetched `fix-login` branch.
async function cloneWithRemoteBranch(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-rename-taken-')))
  tempDirs.push(root)
  git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
  git(root, 'clone', '-q', path.join(root, 'origin.git'), 'user')
  const user = path.join(root, 'user')
  git(
    user,
    '-c',
    'user.name=u',
    '-c',
    'user.email=u@orca.local',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init'
  )
  git(user, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:fix-login')
  git(user, 'fetch', '-q', 'origin')
  return user
}

// Git is unreachable for every command, e.g. the repository's disk went away mid-rename.
const failingExec = async (): Promise<never> => {
  throw new Error('fatal: not a git repository')
}

describe('publishable branch name checks when Git fails', () => {
  it('reports the failure instead of calling the name taken', async () => {
    await expect(publishableBranchNameTaken(failingExec, 'fix-login')).rejects.toThrow(
      'Could not check whether branch fix-login is taken'
    )
  })

  it('reports a failed remote listing instead of calling a fetched remote name free', async () => {
    const user = await cloneWithRemoteBranch()
    const exec = async (args: string[]) => {
      if (args[0] === 'remote') {
        throw new Error('fatal: unable to read config')
      }
      return { stdout: git(user, ...args) }
    }

    await expect(publishableBranchNameTaken(exec, 'fix-login')).rejects.toThrow(
      'Could not check whether branch fix-login is taken'
    )
    await expect(
      publishableBranchNameTaken(async (args) => ({ stdout: git(user, ...args) }), 'fix-login')
    ).resolves.toBe(true)
  })

  it('does not settle on "no distinct name" after trying every suffix', async () => {
    await expect(
      resolveUniqueBranchName(
        [failingExec],
        'fix-login',
        (leaf) => leaf,
        'nautilus',
        publishableBranchNameTaken
      )
    ).rejects.toThrow('Could not check whether branch fix-login is taken')
  })
})
