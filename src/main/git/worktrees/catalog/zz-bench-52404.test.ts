// Temporary benchmark for #52404 (never pushed to the PR): pooled preparations and remote polls at ~1,900 worktrees.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import { listWorktrees } from './worktree-scan-cache'
import { prepareWorktreeCreateCheckout } from '../creation/worktree-create-preparation'
import { discardPreparedWorktree } from '../creation/worktree-preparation-discard'
import { readWorktreeCatalog } from '../../../workspaces/catalog/repo-worktree-catalog-owner'
import { setWorktreeCatalogRouteResolver } from '../../../workspaces/catalog/repo-worktree-catalog-route'
import { createWorktreePreparationLockReason } from '../../../../shared/worktree/creation/create-preparation'
import { getReviewHeadRemoteComponent } from '../../remotes/review-head-remote-identity'
import type { Repo } from '../../../../shared/repository/repo-types'

const WORKTREES = Number(process.env.BENCH_WORKTREES ?? 1900)
const PREPARATIONS = Number(process.env.BENCH_PREPARATIONS ?? 20)
const OUT = process.env.BENCH_OUT ?? join(tmpdir(), 'bench-52404.json')

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()
}

describe('bench #52404', () => {
  it('measures visible catalog rescans and remote probes', { timeout: 1_800_000 }, async () => {
    setWorktreeCatalogRouteResolver(null)
    const root = await realpath(await mkdtemp(join(tmpdir(), 'bench-52404-')))
    const repoPath = join(root, 'repo')
    execFileSync('git', ['init', '--quiet', '-b', 'main', repoPath])
    git(repoPath, ['config', 'user.email', 'b@example.com'])
    git(repoPath, ['config', 'user.name', 'Bench'])
    await writeFile(join(repoPath, 'README.md'), 'bench\n')
    git(repoPath, ['add', '.'])
    git(repoPath, ['commit', '--quiet', '-m', 'init'])
    git(repoPath, ['remote', 'add', 'origin', 'https://github.com/example/bench.git'])
    const setupStart = performance.now()
    execFileSync(
      'bash',
      [
        '-c',
        `for i in $(seq 1 ${WORKTREES}); do git worktree add --quiet -b wt-$i "${root}/wt/wt-$i" main >/dev/null 2>&1 || exit 1; done`
      ],
      { cwd: repoPath }
    )
    const setupMs = performance.now() - setupStart

    const original = gitRunner.gitExecFileAsync
    const spawns = new Map<string, number>()
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
      const key = args.filter((a) => !a.startsWith('-c') && !a.includes('=')).slice(0, 2).join(' ')
      spawns.set(key, (spawns.get(key) ?? 0) + 1)
      return original(args, options)
    })

    const repo: Repo = {
      id: 'bench-52404',
      path: repoPath,
      displayName: 'bench',
      badgeColor: 'blue',
      addedAt: 0,
      kind: 'git'
    }
    let visibleScans = 0
    let visibleScanMs = 0
    let visibleRows = 0
    const readVisible = () =>
      readWorktreeCatalog(
        repo,
        'local:default',
        { kind: 'runtime', maxAgeMs: 600_000 },
        {
          scan: async () => {
            visibleScans += 1
            const start = performance.now()
            const worktrees = await listWorktrees(repoPath)
            visibleScanMs += performance.now() - start
            visibleRows = worktrees.length
            return { kind: 'rows' as const, worktrees }
          }
        }
      )
    await readVisible()
    const scansAfterSeed = visibleScans
    const scanMsAfterSeed = visibleScanMs

    const lockReason = createWorktreePreparationLockReason(randomUUID())
    const cycleStart = performance.now()
    for (let i = 0; i < PREPARATIONS; i++) {
      const preparedPath = join(root, '.orca-preparing', `${process.pid}-${randomUUID()}`)
      await prepareWorktreeCreateCheckout(repoPath, preparedPath, 'main', lockReason)
      await readVisible()
      await discardPreparedWorktree(repoPath, preparedPath, {}, lockReason)
      await readVisible()
    }
    const cycleMs = performance.now() - cycleStart

    const spawnsBeforeRemote = new Map(spawns)
    const sample = Array.from({ length: Math.min(WORKTREES, 200) }, (_, i) =>
      join(root, 'wt', `wt-${i + 1}`)
    )
    const remoteStart = performance.now()
    for (let round = 0; round < 3; round++) {
      await Promise.all(sample.map((cwd) => getReviewHeadRemoteComponent('origin', { cwd })))
    }
    const remoteMs = performance.now() - remoteStart
    const remoteGetUrl = (spawns.get('remote get-url') ?? 0) - (spawnsBeforeRemote.get('remote get-url') ?? 0)

    const result = {
      head: git(process.cwd(), ['rev-parse', 'HEAD']),
      worktrees: WORKTREES,
      visibleRows,
      setupMs: Math.round(setupMs),
      preparations: PREPARATIONS,
      seedScanMs: Math.round(scanMsAfterSeed),
      visibleRescansDuringPreparations: visibleScans - scansAfterSeed,
      visibleRescanMsDuringPreparations: Math.round(visibleScanMs - scanMsAfterSeed),
      preparationCyclesMs: Math.round(cycleMs),
      remotePollWorktrees: sample.length,
      remotePollRounds: 3,
      remoteGetUrlSpawns: remoteGetUrl,
      remotePollMs: Math.round(remoteMs),
      spawns: Object.fromEntries([...spawns].sort((a, b) => b[1] - a[1]))
    }
    console.log(`BENCH-52404 ${JSON.stringify(result)}`)
    await writeFile(OUT, JSON.stringify(result, null, 2))
    expect(visibleRows).toBeGreaterThanOrEqual(WORKTREES)
    await rm(root, { recursive: true, force: true })
  })
})
