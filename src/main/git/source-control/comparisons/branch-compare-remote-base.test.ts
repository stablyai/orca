import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getHistory } from '../history'
import { getBranchCompare } from './branch-compare'

let repo: string

function git(...args: string[]): void {
  execFileSync('git', args, { cwd: repo })
}

async function commitFile(name: string): Promise<void> {
  await writeFile(path.join(repo, name), `${name}\n`)
  git('add', name)
  git('commit', '-q', '-m', name)
}

async function compareAgainst(baseRef: string) {
  const { summary, entries } = await getBranchCompare(repo, baseRef)
  const history = await getHistory(repo, { baseRef, branchOnly: true, branchListOnly: true })
  // The commit list is shown only when both reads resolve the same base commit.
  expect(history.branch?.baseRef.revision).toBe(summary.baseOid)
  return {
    status: summary.status,
    ahead: summary.commitsAhead,
    behind: summary.commitsBehind,
    paths: entries.map((entry) => entry.path).sort(),
    commits: history.items.map((item) => item.subject)
  }
}

beforeEach(async () => {
  repo = await mkdtemp(path.join(tmpdir(), 'orca-branch-compare-local-base-'))
  git('init', '-q')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test User')
  git('config', 'commit.gpgSign', 'false')
})

afterEach(async () => {
  await rm(repo, { recursive: true, force: true })
})

// A replace-ref folder turns the commit-pair cache off, which picks the base without a cached count.
describe.each([
  ['with', false],
  ['without', true]
])('compare and commit list on a local base %s the pair cache', (_label, disableCache) => {
  beforeEach(async () => {
    if (disableCache) {
      await mkdir(path.join(repo, '.git', 'refs', 'replace'), { recursive: true })
    }
  })

  it.each(['master', 'release/24'])('ignores commits a stale local %s is missing', async (base) => {
    git('checkout', '-q', '-b', base)
    await commitFile('base.txt')
    git('checkout', '-q', '-b', 'feature')
    await commitFile('teammate.txt')
    git('update-ref', `refs/remotes/origin/${base}`, 'HEAD')
    await commitFile('feature.txt')

    const featureOnly = {
      status: 'ready',
      ahead: 1,
      behind: 0,
      paths: ['feature.txt'],
      commits: ['feature.txt']
    }
    await expect(compareAgainst(base)).resolves.toEqual(featureOnly)
    await expect(compareAgainst(`refs/heads/${base}`)).resolves.toEqual(featureOnly)

    git('update-ref', '-d', `refs/remotes/origin/${base}`)
    await expect(compareAgainst(base)).resolves.toEqual({
      status: 'ready',
      ahead: 2,
      behind: 0,
      paths: ['feature.txt', 'teammate.txt'],
      commits: ['feature.txt', 'teammate.txt']
    })
  })

  it('keeps a local base that has commits origin lacks', async () => {
    git('checkout', '-q', '-b', 'parent')
    await commitFile('base.txt')
    git('checkout', '-q', '-b', 'pushed')
    await commitFile('teammate.txt')
    git('update-ref', 'refs/remotes/origin/parent', 'HEAD')
    git('checkout', '-q', 'parent')
    await commitFile('unpushed.txt')
    git('checkout', '-q', '-b', 'stacked')
    await commitFile('stacked.txt')

    await expect(compareAgainst('parent')).resolves.toEqual({
      status: 'ready',
      ahead: 1,
      behind: 0,
      paths: ['stacked.txt'],
      commits: ['stacked.txt']
    })
  })
})
