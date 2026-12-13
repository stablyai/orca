import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { reattributeUsageSourcesForWorktrees } from './usage-attribution-invalidation'
import { resolveUsageWorktreePaths } from './usage-worktree-resolver'
import { getUsageScanWorktreeFingerprint, getUsageWorktreeFingerprint } from './usage-worktree-refs'

const fingerprint = (worktrees: { worktreeId: string; path: string; displayName: string }[]) =>
  getUsageWorktreeFingerprint(new Map([['repo', worktrees]]))

const source = (
  name: string,
  projectKey: string,
  worktreeId: string | null = null,
  hasDeferredClaims = false
) => ({
  path: name,
  hasDeferredClaims,
  dailyAggregates: [{ projectKey, worktreeId }],
  sessions: [{ locationBreakdown: [{ locationKey: projectKey, worktreeId }] }]
})

describe('reattributeUsageSourcesForWorktrees', () => {
  const main = { worktreeId: 'repo::/r', path: '/r', displayName: 'r' }
  const feature = { worktreeId: 'repo::/w/feature', path: '/w/feature', displayName: 'feature' }
  const sources = [
    source('main', `worktree:${main.worktreeId}`, main.worktreeId),
    source('feature', `worktree:${feature.worktreeId}`, feature.worktreeId),
    source('inside-new', 'cwd:/w/new/src'),
    source('sibling', 'cwd:/w/newer'),
    source('outside', 'cwd:/elsewhere'),
    source('none', 'unscoped')
  ]
  // Affected sources stay (ownership checks need them) but are marked to be re-read.
  const names = (retained: typeof sources) => {
    expect(retained.map((s) => s.path)).toEqual(sources.map((s) => s.path))
    return retained.filter((s) => !('mtimeMs' in s && s.mtimeMs === -1)).map((s) => s.path)
  }

  it('refreshes nested and physical usage when only a registered junction target changes', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'usage-target-')))
    const old = join(dir, 'old')
    const child = join(old, 'nested')
    const next = join(dir, 'next')
    const alias = join(dir, 'alias')
    try {
      await mkdir(child, { recursive: true })
      await mkdir(next)
      await symlink(old, alias, 'junction')
      const refs = [alias, child].map((path, i) => ({
        path,
        repoId: 'repo',
        worktreeId: String(i),
        displayName: String(i)
      }))
      const snapshot = async () =>
        getUsageScanWorktreeFingerprint(await resolveUsageWorktreePaths(refs))
      const before = await snapshot()
      const rows = [
        source('via-nested-alias', 'worktree:1', '1'),
        source('old-target', 'worktree:0', '0'),
        source('new-target', `cwd:${next}`),
        source('unrelated', `cwd:${join(dir, 'other')}`)
      ]
      await rm(alias)
      await symlink(next, alias, 'junction')
      const after = await snapshot()
      const moved = await reattributeUsageSourcesForWorktrees(rows, before, after)
      expect(moved.map((row) => 'mtimeMs' in row)).toEqual([true, true, true, false])
      expect(await reattributeUsageSourcesForWorktrees(rows, after, await snapshot())).toEqual(rows)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('re-reads only sources a worktree change can re-attribute', async () => {
    const before = fingerprint([main, feature])
    const added = fingerprint([
      main,
      feature,
      { worktreeId: 'repo::/w/new', path: '/w/new', displayName: 'new' }
    ])
    expect(names(await reattributeUsageSourcesForWorktrees(sources, before, added))).toEqual([
      'main',
      'feature',
      'sibling',
      'outside',
      'none'
    ])
    const renamed = fingerprint([main, { ...feature, displayName: 'renamed' }])
    expect(names(await reattributeUsageSourcesForWorktrees(sources, before, renamed))).toEqual([
      'main',
      'inside-new',
      'sibling',
      'outside',
      'none'
    ])
    const nested = fingerprint([
      main,
      feature,
      { worktreeId: 'repo::/r/sub', path: '/r/sub', displayName: 'sub' }
    ])
    expect(names(await reattributeUsageSourcesForWorktrees(sources, before, nested))).not.toContain(
      'main'
    )
  })

  it('drops every source when the cached fingerprint is unreadable', async () => {
    const current = fingerprint([main])
    expect(await reattributeUsageSourcesForWorktrees(sources, null, current)).toEqual([])
    expect(await reattributeUsageSourcesForWorktrees(sources, 'not json', current)).toEqual([])
    expect(await reattributeUsageSourcesForWorktrees(sources, current, current)).toHaveLength(6)
  })

  it('treats a removed macOS /private/tmp alias as the same worktree path', async () => {
    const alias = [source('aliased', 'cwd:/private/tmp/orca-removed-wt/src')]
    const added = fingerprint([
      main,
      { worktreeId: 'repo::/tmp/orca-removed-wt', path: '/tmp/orca-removed-wt', displayName: 'x' }
    ])
    const retained = await reattributeUsageSourcesForWorktrees(alias, fingerprint([main]), added)
    if (process.platform === 'darwin') {
      expect(retained[0]).toMatchObject({ mtimeMs: -1 })
    } else {
      expect(retained[0]).not.toHaveProperty('mtimeMs')
    }
  })

  it('follows a symlinked cwd only for providers whose attribution resolves it', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-attribution-link-')))
    try {
      await mkdir(join(root, 'real', 'src'), { recursive: true })
      await symlink(join(root, 'real'), join(root, 'link'), 'junction')
      const linked = [source('linked', `cwd:${join(root, 'link', 'src')}`)]
      const added = fingerprint([
        main,
        { worktreeId: `repo::${join(root, 'real')}`, path: join(root, 'real'), displayName: 'r' }
      ])
      const marked = async (attributionResolvesCwd: boolean) =>
        (
          await reattributeUsageSourcesForWorktrees(linked, fingerprint([main]), added, {
            attributionResolvesCwd
          })
        )[0]
      expect(await marked(true)).toMatchObject({ mtimeMs: -1 })
      expect(await marked(false)).not.toHaveProperty('mtimeMs')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('re-reads deferred forks whenever any source is re-read, since their owner may release turns', async () => {
    const fork = source('fork', 'cwd:/elsewhere', null, true)
    const before = fingerprint([main, feature])
    const renamed = fingerprint([main, { ...feature, displayName: 'renamed' }])
    const marked = (list: unknown[]) =>
      list.filter((s) => typeof s === 'object' && s !== null && 'mtimeMs' in s).length
    expect(
      marked(await reattributeUsageSourcesForWorktrees([...sources, fork], before, renamed))
    ).toBe(2)
    const unaffected = fingerprint([main, feature, { ...main, worktreeId: 'repo::/x', path: '/x' }])
    expect(marked(await reattributeUsageSourcesForWorktrees([fork], before, unaffected))).toBe(0)
  })

  it('re-checks a symlinked worktree on any catalog change, since its target may have moved', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-attribution-retarget-')))
    try {
      await mkdir(join(root, 'old'))
      await mkdir(join(root, 'new'))
      await symlink(join(root, 'new'), join(root, 'alias'), 'junction')
      const linked = {
        worktreeId: `repo::${join(root, 'alias')}`,
        path: join(root, 'alias'),
        displayName: 'a'
      }
      const cached = [source('linked', `worktree:${linked.worktreeId}`, linked.worktreeId)]
      const unrelated = { worktreeId: 'repo::/elsewhere', path: '/elsewhere', displayName: 'c' }
      const retained = await reattributeUsageSourcesForWorktrees(
        cached,
        fingerprint([linked]),
        fingerprint([linked, unrelated])
      )
      expect(retained[0]).toMatchObject({ mtimeMs: -1 })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
