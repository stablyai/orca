import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getUpstreamStatus,
  invalidateGitUpstreamStatusReads
} from '../source-control/upstream/upstream'

let root = ''
let work = ''
let remote = ''

const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()

async function commitFile(cwd: string, name: string, content: string, msg = name): Promise<void> {
  await writeFile(join(cwd, name), content)
  git(cwd, ['add', name])
  git(cwd, ['commit', '-qm', msg])
}

function cloneTopic(): string {
  const other = join(root, 'other')
  git(root, ['clone', '-q', remote, 'other'])
  git(other, ['config', 'user.name', 'Other'])
  git(other, ['config', 'user.email', 'other@example.invalid'])
  git(other, ['checkout', '-q', 'topic'])
  return other
}

beforeEach(async () => {
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  invalidateGitUpstreamStatusReads()
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-pull-collision-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
  remote = join(root, 'remote.git')
  work = join(root, 'work')
  git(root, ['init', '-q', '--bare', 'remote.git'])
  git(root, ['init', '-q', 'work'])
  git(work, ['config', 'user.name', 'Orca Test'])
  git(work, ['config', 'user.email', 'orca@example.invalid'])
  git(work, ['config', 'core.autocrlf', 'false'])
  git(work, ['remote', 'add', 'origin', remote])
  await commitFile(work, 'file.txt', 'base\n', 'base')
  git(work, ['branch', '-M', 'topic'])
  git(work, ['push', '-q', '-u', 'origin', 'topic'])
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  invalidateGitUpstreamStatusReads()
  await rm(root, { recursive: true, force: true })
})

describe('getUpstreamStatus patch-id collision push destination against real git', () => {
  it('reports twins as pushing to the upstream only when git push would land there', async () => {
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    git(work, ['fetch', '-q', 'origin'])

    const same = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })
    expect(same).toMatchObject({ hasPatchIdCollision: true, pushesToUpstream: true })

    git(work, ['remote', 'add', 'fork', remote])
    git(work, ['config', 'branch.topic.pushRemote', 'fork'])
    invalidateGitUpstreamStatusReads()
    const fork = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })
    expect(fork.hasPatchIdCollision).toBe(true)
    expect(fork.pushesToUpstream).toBeUndefined()

    // A recorded base on the upstream makes plain Push refuse, so Force Push alone is not offered either.
    git(work, ['config', '--unset', 'branch.topic.pushRemote'])
    git(work, ['config', 'branch.topic.base', 'origin/topic'])
    invalidateGitUpstreamStatusReads()
    const refused = await getUpstreamStatus(work, undefined, { divergedProbeMode: 'exact' })
    expect(refused.hasPatchIdCollision).toBe(true)
    expect(refused.pushesToUpstream).toBeUndefined()
  })
})
