import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  createWorktreeHeadIdentityCache,
  readGitCommonHeadIdentities
} from './worktree-head-identity-reader'
import { classifyWorktreeBaseChange } from './worktree-base-directory-event-filter'
import {
  FULL_HEAD_IDENTITY_SCOPE,
  headIdentityEntryKey,
  mergeHeadIdentityScopes,
  PACKED_REFS_HEAD_IDENTITY_SCOPE
} from './worktree-head-identity-scope'

const readIdentities = async (
  ...args: Parameters<typeof readGitCommonHeadIdentities>
): Promise<Awaited<ReturnType<typeof readGitCommonHeadIdentities>>['identities']> =>
  (await readGitCommonHeadIdentities(...args)).identities

const OID_A = 'a'.repeat(40)
const OID_B = 'b'.repeat(40)
const OID_C = 'c'.repeat(40)

describe('readGitCommonHeadIdentities', () => {
  const roots: string[] = []

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  })

  async function makeCommonDir(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'orca-head-reader-'))
    roots.push(root)
    const commonDir = join(root, 'checkout', '.git')
    await mkdir(commonDir, { recursive: true })
    return commonDir
  }

  async function writeLooseRef(commonDir: string, ref: string, oid: string): Promise<void> {
    const refPath = join(commonDir, ...ref.split('/'))
    await mkdir(dirname(refPath), { recursive: true })
    await writeFile(refPath, `${oid}\n`)
  }

  async function addLinkedWorktree(
    commonDir: string,
    name: string,
    worktreePath: string,
    headContent: string
  ): Promise<void> {
    const entry = join(commonDir, 'worktrees', name)
    await mkdir(entry, { recursive: true })
    await writeFile(join(entry, 'HEAD'), `${headContent}\n`)
    await writeFile(join(entry, 'gitdir'), `${join(worktreePath, '.git')}\n`)
  }

  it('reads loose and packed HEAD refs for primary and linked worktrees', async () => {
    const commonDir = await makeCommonDir()
    await writeFile(join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
    await writeLooseRef(commonDir, 'refs/heads/main', OID_A)
    await writeLooseRef(commonDir, 'refs/heads/relative', OID_B)
    await writeFile(
      join(commonDir, 'packed-refs'),
      `# pack-refs with: peeled fully-peeled sorted\n${OID_C} refs/heads/feature\n^${OID_A}\n${OID_C} refs/heads/main\n`
    )
    const linkedPath = join(dirname(commonDir), '..', 'linked-wt')
    await addLinkedWorktree(commonDir, 'linked-wt', linkedPath, 'ref: refs/heads/feature')
    const relative = join(commonDir, 'worktrees', 'rel-wt')
    await mkdir(relative, { recursive: true })
    await writeFile(join(relative, 'HEAD'), 'ref: refs/heads/relative\n')
    await writeFile(join(relative, 'gitdir'), `${join('..', '..', '..', '..', 'rel-wt', '.git')}\n`)

    const identities = await readIdentities(commonDir)

    expect(identities).toContainEqual({
      worktreePath: dirname(commonDir),
      head: OID_A,
      branch: 'refs/heads/main'
    })
    expect(identities).toContainEqual({
      worktreePath: linkedPath,
      head: OID_C,
      branch: 'refs/heads/feature'
    })
    expect(identities).toContainEqual({
      worktreePath: join(dirname(commonDir), '..', 'rel-wt'),
      head: OID_B,
      branch: 'refs/heads/relative'
    })
  })

  it('treats a HEAD on a ref outside refs/heads as detached', async () => {
    const commonDir = await makeCommonDir()
    await writeFile(join(commonDir, 'HEAD'), 'ref: refs/custom/head\n')
    await writeLooseRef(commonDir, 'refs/custom/head', OID_A)

    expect(await readIdentities(commonDir)).toEqual([
      { worktreePath: dirname(commonDir), head: OID_A, branch: null }
    ])
  })

  it('reports a non-branch primary HEAD as detached when the worktree listing fails', async () => {
    const commonDir = await makeCommonDir()
    await writeFile(join(commonDir, 'HEAD'), 'ref: refs/custom/head\n')
    await writeLooseRef(commonDir, 'refs/custom/head', OID_A)
    // A file where the worktrees directory belongs makes the listing fail.
    await writeFile(join(commonDir, 'worktrees'), '')

    const read = await readGitCommonHeadIdentities(commonDir)

    expect(read.complete).toBe(false)
    expect(read.identities).toEqual([
      { worktreePath: dirname(commonDir), head: OID_A, branch: null }
    ])
  })

  it('keeps following a non-branch HEAD target through packed-refs updates', async () => {
    const commonDir = await makeCommonDir()
    await writeFile(join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
    await writeLooseRef(commonDir, 'refs/heads/main', OID_A)
    const linkedPath = join(dirname(commonDir), '..', 'linked-wt')
    await addLinkedWorktree(commonDir, 'linked-wt', linkedPath, 'ref: refs/custom/head')
    const packed = '# pack-refs with: peeled fully-peeled sorted\n'
    await writeFile(join(commonDir, 'packed-refs'), `${packed}${OID_A} refs/custom/head\n`)
    const cache = createWorktreeHeadIdentityCache()
    await readGitCommonHeadIdentities(commonDir, cache, FULL_HEAD_IDENTITY_SCOPE)

    await writeFile(join(commonDir, 'packed-refs'), `${packed}${OID_B} refs/custom/head\n`)
    const warm = await readGitCommonHeadIdentities(
      commonDir,
      cache,
      PACKED_REFS_HEAD_IDENTITY_SCOPE
    )

    expect(warm.identities).toContainEqual({ worktreePath: linkedPath, head: OID_B, branch: null })
  })

  it('rejects traversal-shaped symrefs instead of reading outside the common dir', async () => {
    const commonDir = await makeCommonDir()
    // Crafted HEAD ref names must not traverse through Windows backslash separators.
    await writeFile(join(dirname(commonDir), '..', 'outside.txt'), 'secret\n')
    for (const ref of [
      'refs/heads/../../../outside.txt',
      'refs\\..\\..\\..\\outside.txt',
      'refs/heads/evil:name',
      'refs//heads'
    ]) {
      await writeFile(join(commonDir, 'HEAD'), `ref: ${ref}\n`)
      expect(await readIdentities(commonDir)).toEqual([])
    }
  })

  it('updates primary, packed, and loose branch refs on packed-refs scope while honoring concurrent HEAD checkouts', async () => {
    const commonDir = await makeCommonDir()
    await writeFile(join(commonDir, 'HEAD'), `ref: refs/heads/main\n`)

    const count = 80
    const packedLines = [
      '# pack-refs with: peeled fully-peeled sorted',
      `${OID_A} refs/heads/main`,
      `${OID_B} refs/heads/target-branch`
    ]
    for (let i = 0; i < count; i += 1) {
      const branch = `refs/heads/wt-${i}`
      const wtPath = join(dirname(commonDir), '..', `wt-${i}`)
      await addLinkedWorktree(commonDir, `wt-${i}`, wtPath, `ref: ${branch}`)
      if (i < 5) {
        await writeLooseRef(commonDir, branch, OID_A)
      } else {
        packedLines.push(`${OID_A} ${branch}`)
      }
    }
    await writeFile(join(commonDir, 'packed-refs'), `${packedLines.join('\n')}\n`)

    const cache = createWorktreeHeadIdentityCache()
    const cold = await readGitCommonHeadIdentities(commonDir, cache, FULL_HEAD_IDENTITY_SCOPE)
    expect(cold.complete).toBe(true)
    expect(cold.identities.length).toBe(count + 1)

    // Move primary packed ref, move a late linked packed ref, move a loose ref, delete a packed ref,
    // and concurrently switch wt-1's HEAD to another branch in the same merged batch.
    const movedPackedIndex = count - 1
    packedLines[1] = `${OID_C} refs/heads/main`
    packedLines[packedLines.length - 1] = `${OID_B} refs/heads/wt-${movedPackedIndex}`
    // Remove wt-10 from packed-refs so it no longer resolves.
    const nextPackedLines = packedLines.filter((line) => !line.endsWith(' refs/heads/wt-10'))
    await writeFile(join(commonDir, 'packed-refs'), `${nextPackedLines.join('\n')}\n`)
    await writeLooseRef(commonDir, 'refs/heads/wt-2', OID_C)
    await writeFile(join(commonDir, 'worktrees', 'wt-1', 'HEAD'), 'ref: refs/heads/target-branch\n')

    const mergedScope = mergeHeadIdentityScopes(PACKED_REFS_HEAD_IDENTITY_SCOPE, {
      all: false,
      packedRefs: false,
      primary: false,
      listing: false,
      entryNames: new Set([headIdentityEntryKey('wt-1')])
    })
    const warm = await readGitCommonHeadIdentities(commonDir, cache, mergedScope)
    expect(warm.complete).toBe(true)
    const byPath = new Map(warm.identities.map((id) => [id.worktreePath, id]))
    expect(byPath.get(dirname(commonDir))?.head).toBe(OID_C)
    expect(byPath.get(join(dirname(commonDir), '..', `wt-${movedPackedIndex}`))?.head).toBe(OID_B)
    expect(byPath.get(join(dirname(commonDir), '..', 'wt-2'))?.head).toBe(OID_C)
    expect(byPath.get(join(dirname(commonDir), '..', 'wt-1'))).toEqual({
      worktreePath: join(dirname(commonDir), '..', 'wt-1'),
      head: OID_B,
      branch: 'refs/heads/target-branch'
    })
    expect(byPath.has(join(dirname(commonDir), '..', 'wt-10'))).toBe(false)
  })

  it('classifies packed-refs as packed-refs head-move + full git-status invalidation rather than structural worktree change', () => {
    const change = classifyWorktreeBaseChange(
      {
        key: 'git-common:local:/repo/.git',
        kind: 'git-common',
        path: '/repo/.git',
        repos: new Map([['repo-1', { repoId: 'repo-1', repoName: 'repo', nestWorkspaces: true }]])
      },
      { type: 'update', path: '/repo/.git/packed-refs' }
    )
    expect(change.structureRepoIds).toEqual([])
    expect(change.headIdentityRepoIds).toEqual(['repo-1'])
    expect(change.headMoveRepoIds).toEqual(['repo-1'])
    expect(change.headIdentityScope.all).toBe(false)
    expect(change.headIdentityScope.packedRefs).toBe(true)
    expect(change.gitStatusScope.all).toBe(true)
  })
})
