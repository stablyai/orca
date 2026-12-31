import type { PullRequestDraftContext } from '#shared/source-control/ai/generation/pull-request-generation'
import { fetchDespiteSubmoduleFailure } from '#shared/git/fetch/git-fetch-submodule-failure'
import { isMissingRemoteRefGitError } from '#shared/git/refs/git-missing-remote-ref'
import { isSafeGitRefName } from '#shared/git/status/git-status-upstream-ref'
import { isSafeReviewHeadFetchRemote } from '#shared/worktree/hosted-review/review-head-tracking-ref'
import { ReviewDraftContextError } from '#shared/source-control/ai/generation/review-draft-context-error'
import {
  canQueryRemoteBaseRefs,
  getPullRequestRemoteRefState,
  type PullRequestRemoteRefState
} from './pull-request-remote-ref-probes'

const MAX_PULL_REQUEST_CONTEXT_BYTES = 10 * 1024 * 1024

type GitExec = (
  args: string[],
  options?: { maxBuffer?: number; timeout?: number; timeoutMs?: number }
) => Promise<{ stdout: string; stderr?: string }>

export type PullRequestContextInput = {
  base: string
  currentTitle: string
  currentBody: string
  currentDraft: boolean
}

async function safeExec(execGit: GitExec, args: string[]): Promise<string> {
  try {
    const { stdout } = await execGit(args, { maxBuffer: MAX_PULL_REQUEST_CONTEXT_BYTES })
    return stdout.trim()
  } catch (error) {
    if (error instanceof ReviewDraftContextError) {
      throw error
    }
    return ''
  }
}

function summarizeGitError(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'Git command failed.'
  }
  for (const rawLine of iterateGitOutputLinesFromEnd(error.message)) {
    const line = rawLine.trim()
    if (line.length > 0) {
      return line
    }
  }
  return error.message
}

async function requiredExec(execGit: GitExec, args: string[], label: string): Promise<string> {
  try {
    const { stdout } = await execGit(args, { maxBuffer: MAX_PULL_REQUEST_CONTEXT_BYTES })
    return stdout.trim()
  } catch (error) {
    throw new Error(`${label}: ${summarizeGitError(error)}`)
  }
}

type RemoteBranch = { remote: string; branch: string; ref: string }

function* iterateGitOutputLinesFromEnd(output: string): Generator<string> {
  let lineEnd = output.length
  let index = output.length - 1

  while (index >= 0) {
    const code = output.charCodeAt(index)
    if (code !== 10 && code !== 13) {
      index--
      continue
    }

    const delimiterStart =
      code === 10 && index > 0 && output.charCodeAt(index - 1) === 13 ? index - 1 : index
    yield output.slice(index + 1, lineEnd)
    lineEnd = delimiterStart
    index = delimiterStart - 1
  }

  yield output.slice(0, lineEnd)
}

function parseRemoteBranch(ref: string, remotes: string[]): RemoteBranch | null {
  const remote = [...remotes]
    .sort((a, b) => b.length - a.length)
    .find((candidate) => ref.startsWith(`${candidate}/`))
  if (!remote) {
    return null
  }
  const branch = ref.slice(remote.length + 1)
  return branch ? { remote, branch, ref } : null
}

function parseRemoteRef(ref: string, remotes: string[]): RemoteBranch | null {
  const parsed = parseRemoteBranch(ref, remotes)
  if (parsed) {
    return parsed
  }
  const slashIndex = ref.indexOf('/')
  if (slashIndex <= 0 || slashIndex === ref.length - 1) {
    return null
  }
  const remote = ref.slice(0, slashIndex)
  if (!isSafeReviewHeadFetchRemote(remote)) {
    return null
  }
  return {
    remote,
    branch: ref.slice(slashIndex + 1),
    ref
  }
}

type ComparisonBase = {
  comparisonBase: string
  fetchTarget: RemoteBranch | null
}

/** The preferred base first; a second entry is upstream's copy of the same branch. */
function resolveComparisonBases(
  base: string,
  state: PullRequestRemoteRefState,
  localRef: string | null
): ComparisonBase[] {
  if (!localRef) {
    const qualifiedBase = parseRemoteBranch(base, state.remotes)
    if (qualifiedBase) {
      return [{ comparisonBase: qualifiedBase.ref, fetchTarget: qualifiedBase }]
    }
    if (state.refs.includes(base)) {
      return [{ comparisonBase: base, fetchTarget: parseRemoteRef(base, state.remotes) }]
    }
  }

  const compareRemote = (ref: string) => {
    if (!localRef) {
      return { comparisonBase: ref, fetchTarget: parseRemoteRef(ref, state.remotes) }
    }
    const remote = ref.slice(0, -(base.length + 1))
    return {
      comparisonBase: `refs/remotes/${ref}`,
      fetchTarget: state.remotes.includes(remote) ? { remote, branch: base, ref } : null
    }
  }

  const preferredBases: ComparisonBase[] = []
  for (const ref of [`origin/${base}`, `upstream/${base}`]) {
    const comparison = compareRemote(ref)
    if (
      state.refs.includes(ref) ||
      (!localRef && comparison.fetchTarget && state.remotes.includes(comparison.fetchTarget.remote))
    ) {
      preferredBases.push(comparison)
    }
  }
  if (preferredBases.length > 0) {
    return preferredBases
  }

  const matchingRefs = state.probeUnknown
    ? []
    : state.refs.filter((ref) => ref.endsWith(`/${base}`))
  if (matchingRefs.length === 1) {
    return [compareRemote(matchingRefs[0])]
  }

  return [{ comparisonBase: localRef ?? base, fetchTarget: null }]
}

async function fetchComparisonBase(execGit: GitExec, target: RemoteBranch | null): Promise<void> {
  if (
    !target ||
    !isSafeReviewHeadFetchRemote(target.remote) ||
    !isSafeGitRefName(`refs/remotes/${target.remote}/${target.branch}`)
  ) {
    return
  }
  await requiredExec(
    (args, options) =>
      fetchDespiteSubmoduleFailure(args, (fetchArgs) => execGit(fetchArgs, options)),
    [
      'fetch',
      '--no-tags',
      target.remote,
      `+refs/heads/${target.branch}:refs/remotes/${target.remote}/${target.branch}`
    ],
    'Fetch before generating PR details failed'
  )
}

type PullRequestBranchPreparation = {
  comparisonBase: string
  branchChanged: boolean
}

async function preparePullRequestBranch(
  execGit: GitExec,
  base: string
): Promise<PullRequestBranchPreparation> {
  const localPrefix = 'refs/heads/'
  const remotePrefix = 'refs/remotes/'
  const isLocalRef = base.startsWith(localPrefix)
  const isTrackingRef = base.startsWith(remotePrefix)
  const selector = base.replace(/^refs\/(?:heads|remotes)\//, '')
  const state = await getPullRequestRemoteRefState(
    execGit,
    selector,
    MAX_PULL_REQUEST_CONTEXT_BYTES,
    isLocalRef
  )
  const [preferred, fallback] = isTrackingRef
    ? [{ comparisonBase: base, fetchTarget: parseRemoteBranch(selector, state.remotes) }]
    : resolveComparisonBases(selector, state, isLocalRef ? base : null)
  let comparisonBase = preferred.comparisonBase
  // Fetch only selected base; unrelated stale contributor remotes must not block generation.
  try {
    await fetchComparisonBase(execGit, preferred.fetchTarget)
  } catch (error) {
    // Any other failure must surface: upstream's branch could be the wrong base.
    if (
      !fallback?.fetchTarget ||
      !state.remotes.includes(fallback.fetchTarget.remote) ||
      !isMissingRemoteRefGitError(error)
    ) {
      throw error
    }
    await fetchComparisonBase(execGit, fallback.fetchTarget)
    comparisonBase = fallback.comparisonBase
  }
  return {
    comparisonBase,
    // Generation must be read-only: rebase can mutate the live app worktree and trigger Electron/Vite reload.
    branchChanged: false
  }
}

export async function getPullRequestDraftContext(
  execGit: GitExec,
  input: PullRequestContextInput
): Promise<PullRequestDraftContext | null> {
  const base = input.base.trim()
  if (!base || base.startsWith('-') || !canQueryRemoteBaseRefs(base)) {
    return null
  }

  const { comparisonBase, branchChanged } = await preparePullRequestBranch(execGit, base)
  const [branch, mergeBase] = await Promise.all([
    safeExec(execGit, ['branch', '--show-current']),
    safeExec(execGit, ['merge-base', comparisonBase, 'HEAD'])
  ])
  if (!mergeBase) {
    return null
  }

  const range = `${mergeBase}..HEAD`
  const [commitSummary, changeSummary, patch] = await Promise.all([
    safeExec(execGit, [
      'log',
      '--no-show-signature',
      '--no-color',
      '--encoding=UTF-8',
      '--pretty=format:- %s',
      '--max-count=50',
      range
    ]),
    safeExec(execGit, ['-c', 'core.quotePath=false', 'diff', '--name-status', range]),
    safeExec(execGit, [
      '-c',
      'core.quotePath=false',
      'diff',
      '--patch',
      '--minimal',
      '--no-color',
      '--no-ext-diff',
      range
    ])
  ])

  if (!commitSummary && !changeSummary && !patch) {
    return null
  }

  return {
    branch: branch || null,
    base,
    branchChangedByPreparation: branchChanged,
    currentTitle: input.currentTitle,
    currentBody: input.currentBody,
    currentDraft: input.currentDraft,
    commitSummary,
    changeSummary,
    patch
  }
}
