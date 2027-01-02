import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  createWorktreeHeadIdentityCache,
  readGitCommonHeadIdentities
} from './worktree-head-identity-reader'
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

  it('preserves primaryCheckoutPath when the common Git dir is not named .git', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-head-reader-sep-'))
    roots.push(root)
    const commonDir = join(root, 'modules', 'submod')
    const checkoutPath = join(root, 'checkout')
    await mkdir(commonDir, { recursive: true })
    await writeFile(join(commonDir, 'HEAD'), 'ref: refs/heads/main\n')
    await writeLooseRef(commonDir, 'refs/heads/main', OID_A)

    const cache = createWorktreeHeadIdentityCache()
    const first = await readGitCommonHeadIdentities(
      commonDir,
      cache,
      FULL_HEAD_IDENTITY_SCOPE,
      checkoutPath
    )
    expect(first.complete).toBe(true)
    expect(first.identities).toEqual([
      {
        worktreePath: checkoutPath,
        head: OID_A,
        branch: 'refs/heads/main'
      }
    ])

    // Removing primaryCheckoutPath after an unreadable HEAD read must clear primaryUnverified so bare reads stay complete.
    await rm(join(commonDir, 'HEAD'))
    await mkdir(join(commonDir, 'HEAD'))
    const unreadable = await readGitCommonHeadIdentities(
      commonDir,
      cache,
      FULL_HEAD_IDENTITY_SCOPE,
      checkoutPath
    )
    expect(unreadable.complete).toBe(false)

    const bare = await readGitCommonHeadIdentities(commonDir, cache, FULL_HEAD_IDENTITY_SCOPE)
    expect(bare.complete).toBe(true)
    expect(bare.identities).toEqual([])
  })
})
