import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { l12DelegationBranch } from './l12-driver'
import {
  L12_SCRATCH,
  cleanupL12Branches,
  l12CleanupPlan,
  verifyL12Target,
  type GitHubRepoRead
} from './l12-scratch-pin'

const ATTEMPT = `cbd_${'a'.repeat(24)}`
const OTHER_ATTEMPT = `cbd_${'b'.repeat(24)}`
const SCRATCH_URL = 'https://github.com/stablyai/orca-bots-scratch.git'
const github: GitHubRepoRead = async () => ({ ...L12_SCRATCH })

describe('L12 live target pin and branch cleanup', () => {
  let dir: string
  let clone: string
  let origin: string
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: clone,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()

  // Built once and copied per test: a file copy, not seven git processes, on a busy machine.
  let template: string
  beforeAll(() => {
    template = mkdtempSync(join(tmpdir(), 'l12-pin-template-'))
    const run = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, stdio: 'ignore' })
    run(template, 'init', '-q', '--bare', '-b', 'main', 'origin.git')
    const work = join(template, 'clone')
    mkdirSync(work)
    run(work, 'init', '-q', '-b', 'main')
    run(work, 'config', 'user.email', 'l12@example.invalid')
    run(work, 'config', 'user.name', 'L12')
    writeFileSync(join(work, 'README.md'), 'scratch\n')
    run(work, 'add', '.')
    run(work, 'commit', '-q', '-m', 'base')
    run(work, 'remote', 'add', 'origin', SCRATCH_URL)
  })
  afterAll(() => rmSync(template, { recursive: true, force: true }))

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'l12-pin-'))
    cpSync(template, dir, { recursive: true })
    origin = join(dir, 'origin.git')
    clone = join(dir, 'clone')
  })

  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const verify = (over: Partial<Parameters<typeof verifyL12Target>[0]> = {}) =>
    verifyL12Target({
      clone,
      repoPath: clone,
      env: { L12_LIVE_GO: '1' },
      readGitHub: github,
      ...over
    })

  it('passes the scratch repository, and sweeps only leftover l12 scratch refs', async () => {
    git('branch', 'l12-unpushed-old')
    git('update-ref', 'refs/remotes/origin/l12-unreachable-old', 'HEAD')
    git('branch', 'keep-me')
    const { swept } = await verify({
      env: {
        L12_LIVE_GO: '1',
        L12_SCRATCH_REPO: L12_SCRATCH.fullName,
        L12_SCRATCH_REPO_ID: String(L12_SCRATCH.id)
      }
    })
    expect(swept.sort()).toEqual([
      'refs/heads/l12-unpushed-old',
      'refs/remotes/origin/l12-unreachable-old'
    ])
    expect(git('branch', '--list', 'keep-me')).toContain('keep-me')
  })

  it('refuses without L12_LIVE_GO=1', async () => {
    await expect(verify({ env: {} })).rejects.toThrow(/L12_LIVE_GO=1/)
  })

  it('refuses overrides that name another repository or id', async () => {
    await expect(
      verify({ env: { L12_LIVE_GO: '1', L12_SCRATCH_REPO: 'acme/app' } })
    ).rejects.toThrow(/may only confirm/)
    await expect(verify({ env: { L12_LIVE_GO: '1', L12_SCRATCH_REPO_ID: '1' } })).rejects.toThrow(
      /may only confirm/
    )
  })

  it('refuses a clone of another repository', async () => {
    git('remote', 'set-url', 'origin', 'https://github.com/acme/app.git')
    await expect(verify()).rejects.toThrow(/origin is acme\/app/)
  })

  it('refuses a --repo that is not the clone', async () => {
    await expect(verify({ repoPath: dir })).rejects.toThrow(/does not resolve to --clone/)
  })

  it('refuses when GitHub answers another id or name for the scratch repository', async () => {
    await expect(
      verify({ readGitHub: async () => ({ fullName: L12_SCRATCH.fullName, id: 42 }) })
    ).rejects.toThrow(/expected id 1467299158/)
    await expect(
      verify({ readGitHub: async () => ({ fullName: 'acme/renamed', id: L12_SCRATCH.id }) })
    ).rejects.toThrow(/acme\/renamed/)
  })

  it("cleanup deletes only the branches of the evidence's own attempts, and is dry by default", async () => {
    git('remote', 'set-url', 'origin', origin)
    git('push', '-q', 'origin', 'HEAD:main')
    for (const id of [ATTEMPT, OTHER_ATTEMPT]) {
      git('push', '-q', 'origin', `HEAD:refs/heads/${l12DelegationBranch(id)}`)
    }
    const file = join(dir, 'R1.json')
    writeFileSync(file, JSON.stringify({ attempts: [ATTEMPT, 'main', '../x', 'cbd_short'] }))
    const plan = l12CleanupPlan([file])
    expect(plan).toEqual([l12DelegationBranch(ATTEMPT)])

    const dry = await cleanupL12Branches({ clone, branches: plan, apply: false })
    expect(dry).toEqual({ present: plan, deleted: [] })
    expect(git('ls-remote', 'origin', `refs/heads/${plan[0]}`)).not.toBe('')

    const applied = await cleanupL12Branches({ clone, branches: plan, apply: true })
    expect(applied.deleted).toEqual(plan)
    const left = git('ls-remote', '--heads', 'origin')
    expect(left).not.toContain(plan[0])
    expect(left).toContain(l12DelegationBranch(OTHER_ATTEMPT))
    expect(left).toContain('refs/heads/main')
  })
})
