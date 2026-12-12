import { describe, expect, it } from 'vitest'
import type { DirCache, TreeNode } from '../tree/file-explorer-types'
import { getRevealTarget, resolveListedRevealTarget } from './file-explorer-paths'

const NFC = 'café'
const NFD = 'café'

function node(path: string, isDirectory: boolean): TreeNode {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return { name, path, relativePath: name, isDirectory, depth: 0 }
}

function requested(filePath: string) {
  const target = getRevealTarget('/r', filePath)!
  return { ...target, listedAncestorCount: target.ancestorDirs.length }
}

const LISTED_NFD: Record<string, DirCache> = {
  '/r': { children: [node(`/r/${NFD}`, true)] },
  [`/r/${NFD}`]: { children: [node(`/r/${NFD}/${NFD}.ts`, false)] }
}

describe('resolveListedRevealTarget', () => {
  it('re-spells a composed request on the decomposed names the host listed', () => {
    expect(
      resolveListedRevealTarget(requested(`/r/${NFC}/${NFC}.ts`), '/r', LISTED_NFD, {
        foldUnicode: true
      })
    ).toEqual({
      targetPath: `/r/${NFD}/${NFD}.ts`,
      ancestorDirs: [`/r/${NFD}`],
      listedAncestorCount: 1
    })
  })

  it('leaves an ancestor unconfirmed until its parent is listed', () => {
    const rootOnly = { '/r': LISTED_NFD['/r'] }
    const resolved = resolveListedRevealTarget(requested(`/r/${NFC}/${NFC}.ts`), '/r', rootOnly, {
      foldUnicode: true
    })
    expect(resolved.ancestorDirs).toEqual([`/r/${NFD}`])
    expect(resolved.listedAncestorCount).toBe(1)
    expect(resolved.targetPath).toBe(`/r/${NFC}/${NFC}.ts`)
  })

  it('keeps byte-exact spellings when the host does not fold', () => {
    const target = requested(`/r/${NFC}/${NFC}.ts`)
    expect(resolveListedRevealTarget(target, '/r', LISTED_NFD, { foldUnicode: false })).toBe(target)
  })

  it('re-bases an unlisted step on the listed parent and waits for the rest of a paged listing', () => {
    const paged: Record<string, DirCache> = {
      '/r': { children: [node(`/r/${NFD}`, true)] },
      [`/r/${NFD}`]: {
        children: [node(`/r/${NFD}/a.ts`, false)],
        more: { after: { name: 'a.ts', isDirectory: false } }
      }
    }
    const resolved = resolveListedRevealTarget(requested(`/r/${NFC}/z.ts`), '/r', paged, {
      foldUnicode: true
    })
    expect(resolved.targetPath).toBe(`/r/${NFD}/z.ts`)
  })

  it('never picks a same-named child for the display root itself', () => {
    const rootTarget = { targetPath: `/r/${NFC}`, ancestorDirs: [], listedAncestorCount: 0 }
    const sameNamed: Record<string, DirCache> = {
      [`/r/${NFC}`]: { children: [node(`/r/${NFC}/${NFC}`, true)] }
    }
    expect(
      resolveListedRevealTarget(rootTarget, `/r/${NFC}`, sameNamed, { foldUnicode: true })
        .targetPath
    ).toBe(`/r/${NFC}`)
  })
})
