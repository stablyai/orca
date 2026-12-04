import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { WorktreeHeadIdentity } from '../../../../shared/worktree/types'
import { resolveCachedBranchRefs } from './worktree-head-identity-rebaseline'

const PACKED = 'a'.repeat(40)
const LOOSE = 'b'.repeat(40)
const UNREADABLE = Symbol('unreadable')
const NFC = 'refs/heads/café'
const NFD = 'refs/heads/café'

// Independent of the production fold so the fake OS open cannot share its blind spots.
const osFold = (ref: string): string => ref.normalize('NFD').toUpperCase()

type Case = {
  headRef: string
  loose: Record<string, string>
  packed: Record<string, string>
  byteExactFs?: boolean
  expected: string
  directReads?: string[]
}

const roots: string[] = []

describe('resolveCachedBranchRefs packed-refs-only pass', () => {
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  })

  it.each<[string, Case]>([
    [
      'exact-case loose shadows packed',
      {
        headRef: 'refs/heads/main',
        loose: { 'refs/heads/main': LOOSE },
        packed: { 'refs/heads/main': PACKED },
        expected: LOOSE
      }
    ],
    [
      'case-only loose shadows packed',
      {
        headRef: 'refs/heads/Feature',
        loose: { 'refs/heads/feature': LOOSE },
        packed: { 'refs/heads/Feature': PACKED },
        expected: LOOSE
      }
    ],
    [
      'NFD loose shadows NFC packed',
      { headRef: NFC, loose: { [NFD]: LOOSE }, packed: { [NFC]: PACKED }, expected: LOOSE }
    ],
    [
      'newer loose in a differently cased dir shadows packed',
      {
        headRef: 'refs/heads/Team/topic',
        loose: { 'refs/heads/team/topic': LOOSE },
        packed: { 'refs/heads/Team/topic': PACKED },
        expected: LOOSE
      }
    ],
    [
      'byte-exact fs keeps packed for a case variant',
      {
        headRef: 'refs/heads/Feature',
        loose: { 'refs/heads/feature': LOOSE },
        packed: { 'refs/heads/Feature': PACKED },
        byteExactFs: true,
        expected: PACKED
      }
    ],
    [
      'packed-only resolves without a per-ref read',
      {
        headRef: 'refs/heads/packed-only',
        loose: { 'refs/heads/other': LOOSE },
        packed: { 'refs/heads/packed-only': PACKED },
        expected: PACKED,
        directReads: []
      }
    ],
    [
      'loose-only resolves',
      {
        headRef: 'refs/heads/Loose-only',
        loose: { 'refs/heads/loose-only': LOOSE },
        packed: {},
        expected: LOOSE
      }
    ]
  ])('%s', async (_name, c) => {
    const root = await mkdtemp(join(tmpdir(), 'orca-head-rebaseline-'))
    roots.push(root)
    const commonDirPath = join(root, '.git')
    await mkdir(join(commonDirPath, 'refs', 'heads'), { recursive: true })
    // Real readdir lists on-disk names; the injected reader stands in for the OS open.
    for (const ref of Object.keys(c.loose)) {
      const path = join(commonDirPath, ...ref.split('/'))
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, '\n')
    }
    const openLoose = (ref: string): string | undefined =>
      Object.entries(c.loose).find(([disk]) =>
        c.byteExactFs ? disk === ref : osFold(disk) === osFold(ref)
      )?.[1]
    const directReads: string[] = []
    const resolved = new Map<string, string | null>()
    const entries = new Map<string, WorktreeHeadIdentity>([
      ['wt', { worktreePath: join(root, 'wt'), head: PACKED, branch: c.headRef }]
    ])
    const unreadable = await resolveCachedBranchRefs<typeof UNREADABLE>({
      commonDirPath,
      entries,
      skippedNames: new Set(),
      resolved,
      asObjectId: (value) => value ?? null,
      packedRefs: async () => ({ get: (ref) => c.packed[ref] }),
      resolveRefToOid: async (_dir, ref, packedRefs) => {
        directReads.push(ref)
        const loose = openLoose(ref)
        if (loose !== undefined) {
          return loose
        }
        const packed = await packedRefs()
        return typeof packed === 'symbol' ? packed : (packed.get(ref) ?? null)
      }
    })
    expect(unreadable.size).toBe(0)
    expect(resolved.get(c.headRef)).toBe(c.expected)
    if (c.directReads) {
      expect(directReads).toEqual(c.directReads)
    }
  })
})
