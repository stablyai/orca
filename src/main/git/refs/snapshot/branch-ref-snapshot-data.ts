import type { BaseRefSearchResult } from '../../../../shared/repository/repo-types'
import { branchRefLabel } from '../../../../shared/git/refs/branch-ref-label'
import { getRefSearchTokens } from '../../../../shared/git/refs/ref-search-tokens'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import { isRemoteHeadRef } from '../../../../shared/source-control/hosted-review/hosted-review-refs'

export type BranchRef = {
  refName: string
  oid: string
  committedAt: number
  symref: string
  label: string
  searchName: string
}

const BRANCH_REF_LISTING_ARGS = [
  'for-each-ref',
  '--sort=refname',
  '--sort=-committerdate',
  '--format=%(refname)%00%(objectname)%00%(committerdate:unix)%00%(symref)'
]

export const BRANCH_REF_SNAPSHOT_ARGS = [...BRANCH_REF_LISTING_ARGS, 'refs/heads', 'refs/remotes']

/** The full refs that could be named exactly `name`, locally and per remote. */
export function exactBranchRefNames(
  name: string,
  remotes: readonly string[],
  remoteOnly: boolean
): Set<string> {
  if (!isSafeGitRefName(`refs/heads/${name}`)) {
    return new Set()
  }
  return new Set([
    ...(remoteOnly ? [] : [`refs/heads/${name}`]),
    ...(name.includes('/') ? [`refs/remotes/${name}`] : []),
    ...remotes.map((remote) => `refs/remotes/${remote}/${name}`)
  ])
}

export function exactBranchRefArgs(refs: ReadonlySet<string>): string[] {
  // A plain `refs/heads/feature` also lists every feature/* branch; a glob must match the whole name.
  const patterns = [...refs].map((ref) => ref.replace(/[A-Za-z0-9](?=[^A-Za-z0-9]*$)/, '[$&]'))
  return [...BRANCH_REF_LISTING_ARGS, '--', ...patterns]
}

export function isExactBranchRow(row: BaseRefSearchResult, name: string): boolean {
  return row.localBranchName === name || branchRefLabel(row.refName) === name
}

export function parseBranchRef(line: string): BranchRef | null {
  const [refName, oid, timestamp, symref = ''] = line.replace(/\r$/, '').split('\0')
  if (!refName || !oid || !isSafeGitRefName(refName) || !/^refs\/(heads|remotes)\//.test(refName)) {
    return null
  }
  const label = branchRefLabel(refName)
  return {
    refName,
    oid,
    committedAt: Number.isFinite(Number(timestamp)) ? Number(timestamp) * 1000 : 0,
    symref,
    label,
    searchName: label.toLowerCase()
  }
}

export function resolveConfiguredRemoteBranchName(
  fullRef: string,
  remoteNames: readonly string[] | ReadonlySet<string>
): string | null {
  if (!fullRef.startsWith('refs/remotes/')) {
    return null
  }
  const remoteAndBranch = fullRef.slice('refs/remotes/'.length)
  if ('has' in remoteNames) {
    for (
      let slash = remoteAndBranch.lastIndexOf('/');
      slash > 0;
      slash = remoteAndBranch.lastIndexOf('/', slash - 1)
    ) {
      if (remoteNames.has(remoteAndBranch.slice(0, slash))) {
        return remoteAndBranch.slice(slash + 1) || null
      }
    }
    return null
  }
  // Snapshot callers already order their arrays by longest name first.
  const remote = remoteNames.find((name) => remoteAndBranch.startsWith(`${name}/`))
  return remote ? remoteAndBranch.slice(remote.length + 1) || null : null
}

export function resolveLocalBranchName(
  fullRef: string,
  fallback: string,
  remotes: readonly string[] | ReadonlySet<string>
): string {
  if (fullRef.startsWith('refs/heads/')) {
    return fullRef.slice('refs/heads/'.length) || fallback
  }
  if (!fullRef.startsWith('refs/remotes/')) {
    return fallback
  }
  return (
    (resolveConfiguredRemoteBranchName(fullRef, remotes) ??
      fullRef.slice('refs/remotes/'.length).split('/').slice(1).join('/')) ||
    fallback
  )
}

// Substring match, or tokens matched per segment (git `*` never crosses `/`): without an edge
// slash the ref has one segment per token; an edge slash requires a further segment on that side.
function createBranchRefMatcher(query: string): (searchName: string) => boolean {
  const tokens = getRefSearchTokens(query)
  const leading = query.startsWith('/')
  const trailing = query.endsWith('/')
  const segmented = tokens.length > 1 || (tokens.length === 1 && (leading || trailing))
  const matchesAt = (segments: string[], start: number): boolean =>
    tokens.every((token, index) => segments[start + index].includes(token))
  return (searchName) => {
    if (searchName.includes(query)) {
      return true
    }
    if (!segmented) {
      return false
    }
    const segments = searchName.split('/')
    const lastStart = segments.length - tokens.length - (trailing ? 1 : 0)
    if (!leading && !trailing) {
      return lastStart === 0 && matchesAt(segments, 0)
    }
    for (let start = leading ? 1 : 0; start <= lastStart; start += 1) {
      if (matchesAt(segments, start)) {
        return true
      }
    }
    return false
  }
}

export function projectBranchRefs(
  refs: Iterable<BranchRef>,
  remotes: string[],
  query: string,
  limit: number,
  remoteOnly = false
): BaseRefSearchResult[] {
  const results: BaseRefSearchResult[] = []
  const project = createBranchRefProjection(remotes, query, remoteOnly)
  for (const ref of refs) {
    const result = project(ref)
    if (result) {
      results.push(result)
    }
    if (results.length >= limit) {
      break
    }
  }
  return results
}

export function createBranchRefProjection(
  remotes: string[],
  query: string,
  remoteOnly = false
): (ref: BranchRef) => BaseRefSearchResult | null {
  const normalized = query
    .trim()
    .replace(/[*?[\]\\]/g, '')
    .toLowerCase()
  const matches = createBranchRefMatcher(normalized)
  const longestFirst = [...remotes].sort((left, right) => right.length - left.length)
  return (ref) => {
    if (
      (remoteOnly && !ref.refName.startsWith('refs/remotes/')) ||
      !matches(ref.searchName) ||
      isRemoteHeadRef(ref.refName, longestFirst)
    ) {
      return null
    }
    return {
      refName: ref.refName,
      localBranchName: resolveLocalBranchName(ref.refName, ref.label, longestFirst)
    }
  }
}
