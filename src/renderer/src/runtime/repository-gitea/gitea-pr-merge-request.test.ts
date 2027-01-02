import { describe, expect, it } from 'vitest'
import type { GiteaPrDetails } from '#shared/source-control/gitea/gitea-pr-types'
import { GiteaMergePR } from '#shared/rpc-contract/source-control/gitea-params'
import {
  buildGiteaMergeRpcParams,
  giteaMergeHeadMoved,
  giteaMergeMethodsFrom,
  giteaRepoSelector,
  normalizeGiteaHeadSha
} from './gitea-pr-merge-request'

const HEAD = 'F1E2D3C4B5A6978877665544332211FFEEDDCCBB'

function detailsWithMerge(
  merge: Pick<GiteaPrDetails['merge'], 'allowed' | 'default'>
): Pick<GiteaPrDetails, 'merge'> {
  return { merge }
}

describe('giteaRepoSelector', () => {
  // A folder workspace holds many repositories; the merge must address the one the user selected.
  it('addresses the selected repository, never the workspace root', () => {
    const submodule = { id: 'repo-submodule-api', path: '/workspace/apps/api' }
    expect(giteaRepoSelector(submodule)).toBe('repo-submodule-api')
    expect(giteaRepoSelector(submodule)).not.toBe('/workspace')
  })

  it('falls back to the path when the record has no id', () => {
    expect(giteaRepoSelector({ id: '   ', path: '/workspace/apps/web' })).toBe(
      '/workspace/apps/web'
    )
  })
})

describe('normalizeGiteaHeadSha', () => {
  it('treats the same commit in either case as one head', () => {
    expect(normalizeGiteaHeadSha(`  ${HEAD.toLowerCase()} `)).toBe(HEAD.toLowerCase())
    expect(giteaMergeHeadMoved(HEAD, HEAD.toLowerCase())).toBe(false)
  })

  it('reports a moved head only when both heads are known', () => {
    expect(giteaMergeHeadMoved(HEAD, '0123456789abcdef0123456789abcdef01234567')).toBe(true)
    // An unknown head cannot prove the PR moved, so a reread stays the caller's job.
    expect(giteaMergeHeadMoved(HEAD, null)).toBe(false)
    expect(giteaMergeHeadMoved(null, HEAD)).toBe(false)
  })
})

describe('buildGiteaMergeRpcParams', () => {
  it('carries the selected repo, the chosen method, and the head the user saw', () => {
    expect(
      buildGiteaMergeRpcParams({
        repo: { id: 'repo-submodule-api', path: '/workspace/apps/api' },
        number: 42,
        method: 'squash',
        headSha: HEAD
      })
    ).toStrictEqual({
      repo: 'repo-submodule-api',
      number: 42,
      method: 'squash',
      expectedHeadSha: HEAD.toLowerCase(),
      wakeWslDistro: true
    })
  })

  it('sends no merge at all while the head is unknown', () => {
    // Why: the host only fences a merge that carries a head; unfenced, it would merge whatever it now sees.
    expect(
      buildGiteaMergeRpcParams({
        repo: { id: 'repo-single', path: '/workspace' },
        number: 7,
        method: 'merge',
        headSha: undefined
      })
    ).toBeNull()
    expect(
      buildGiteaMergeRpcParams({
        repo: { id: 'repo-single', path: '/workspace' },
        number: 7,
        method: 'merge',
        headSha: '   '
      })
    ).toBeNull()
  })

  it('leaves the method out so the server applies its own default', () => {
    const params = buildGiteaMergeRpcParams({
      repo: { id: 'repo-single', path: '/workspace' },
      number: 11,
      method: null,
      headSha: HEAD
    })
    expect(params && 'method' in params).toBe(false)
    expect(params).toMatchObject({ repo: 'repo-single', number: 11 })
  })

  // The host parses every call with this schema; a builder that drifts would fail only after the click.
  it('builds params the host schema accepts', () => {
    const params = buildGiteaMergeRpcParams({
      repo: { id: 'repo-submodule-api', path: '/workspace/apps/api' },
      number: 42,
      method: 'rebase-merge',
      headSha: HEAD
    })
    expect(GiteaMergePR.safeParse(params).success).toBe(true)
  })
})

describe('giteaMergeMethodsFrom', () => {
  it('keeps only the methods the server allows, in its order', () => {
    expect(
      giteaMergeMethodsFrom(detailsWithMerge({ allowed: ['squash', 'merge'], default: 'squash' }))
    ).toStrictEqual({ methods: ['squash', 'merge'], defaultMethod: 'squash' })
  })

  it('never defaults to a method the server withheld', () => {
    // A hidden method that stayed the default would send a request the menu never offered.
    expect(
      giteaMergeMethodsFrom(detailsWithMerge({ allowed: ['rebase'], default: 'merge' }))
    ).toStrictEqual({ methods: ['rebase'], defaultMethod: 'rebase' })
  })

  it('offers nothing until the server settings arrive', () => {
    expect(giteaMergeMethodsFrom(null)).toStrictEqual({ methods: [], defaultMethod: null })
    expect(
      giteaMergeMethodsFrom(detailsWithMerge({ allowed: [], default: 'merge' }))
    ).toStrictEqual({ methods: [], defaultMethod: null })
  })
})
