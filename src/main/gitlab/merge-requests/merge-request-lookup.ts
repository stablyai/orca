import { getReviewBranchSource } from '../../github/client/lookup/tracked-upstream-branch'
import {
  createGitLabBranchDiscovery,
  isActiveGitLabReview,
  type GitLabBranchReview
} from './branch-review-discovery'
import { resolveReviewSourceProject } from './branch-review-source'
import {
  forgetReviewProjectIdentity,
  peekForkParent,
  readReviewProjectIdentity,
  type ForkParent
} from './review-project-identity'
import { forgetMergedMRCommitMembership } from './merged-mr-commit-membership'
import { isStaleCompletedImplicitMR } from './completed-mr-visibility'
import {
  getRemoteHeadBranchName,
  getRepoDefaultBranchName,
  shouldHideNonOpenReviewOnDefaultBranch
} from '../../source-control/repo-default-branch'
import { extractExecError } from '../../git/command-runner/process-capture/exec-error'
import { classifyGlabError } from '../requests/glab-error-classification'
import type { GitReviewBranchSource } from '#shared/git/remotes/git-review-branch-source'
import type { MRInfo } from '#shared/gitlab/gitlab-types'
import { derivePipelineStatus, mapMRInfo } from '../requests/gitlab-response-mapping'
import { acquire, release } from '../requests/glab-request-admission'
import { getGlabKnownHosts } from '../projects/gitlab-known-host-probe'
import {
  getProjectRef,
  glabHostnameArgs,
  glabProjectExecOptions
} from '../projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import type { ProjectRef } from '../projects/project-ref-parser'
import { encodedProject } from '../projects/project-path-encoding'
import {
  hasHostedReviewLocalGitOptions,
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../source-control/hosted-review-git-options'

type BranchReviewOptions = HostedReviewExecutionOptions & {
  currentHeadOid?: string | null
  userRefresh?: boolean
}

type HostedReviewLocalGitOptions = ReturnType<typeof getHostedReviewLocalGitOptions>

function hostedReviewLocalGitOptionArgs(
  options: HostedReviewExecutionOptions = {}
): [] | [HostedReviewLocalGitOptions] {
  return hasHostedReviewLocalGitOptions(options) ? [getHostedReviewLocalGitOptions(options)] : []
}

/** Failures and confirmed absence return null. */
export async function getMergeRequest(
  repoPath: string,
  iid: number,
  connectionId?: string | null,
  options: HostedReviewExecutionOptions = {}
): Promise<MRInfo | null> {
  const localGitArgs = hostedReviewLocalGitOptionArgs(options)
  const localGitOptions = localGitArgs[0] ?? {}
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions)
  const projectRef = await getProjectRef(repoPath, knownHosts, connectionId, ...localGitArgs)
  await acquire()
  try {
    const args = projectRef
      ? [
          'api',
          ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
          `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}`
        ]
      : // `mr view --output json` needs glab 1.37; :fullpath reads the same cwd project.
        ['api', `projects/:fullpath/merge_requests/${iid}`]
    const { stdout } = await glabExecFileAsync(
      args,
      glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
    )
    const data = JSON.parse(stdout) as Parameters<typeof mapMRInfo>[0] & {
      head_pipeline?: { status?: string } | null
      pipeline?: { status?: string } | null
    }
    // glab serializes GitLab's null changes_count as ''.
    if (data.changes_count === '') {
      data.changes_count = null
    }
    // Why: older GitLab instances expose `pipeline` instead of `head_pipeline`; try both.
    const pipelineStatus = derivePipelineStatus(data.head_pipeline ?? data.pipeline ?? null)
    return mapMRInfo(data, pipelineStatus)
  } catch {
    return null
  } finally {
    release()
  }
}

export async function getMergeRequestForBranch(
  repoPath: string,
  branch: string,
  linkedMRIid?: number | null,
  connectionId?: string | null,
  options: BranchReviewOptions = {},
  // Strict callers need failures distinguished from confirmed missing reviews.
  throwOnFailure = false
): Promise<MRInfo | null> {
  const branchName = branch.replace(/^refs\/heads\//, '')
  if (!branchName && linkedMRIid == null) {
    return null
  }
  const localGitArgs = hostedReviewLocalGitOptionArgs(options)
  const localGitOptions = localGitArgs[0] ?? {}
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions)
  const projectRef = await getProjectRef(repoPath, knownHosts, connectionId, ...localGitArgs)
  if (!projectRef) {
    return null
  }
  const lookup: BranchMergeRequestLookup = {
    repoPath,
    branchName,
    projectRef,
    originPath: projectRef.path,
    connectionId,
    localGitOptions,
    options
  }
  await acquire()
  try {
    return typeof linkedMRIid === 'number'
      ? await findLinkedMergeRequest(lookup, linkedMRIid)
      : await findMergeRequestOfBranch(lookup)
  } catch (error) {
    if (throwOnFailure) {
      throw error
    }
    return null
  } finally {
    release()
  }
}

type BranchMergeRequestLookup = {
  repoPath: string
  branchName: string
  /** The project whose merge requests are read: origin's, or the parent of that fork. */
  projectRef: ProjectRef
  originPath: string
  connectionId: string | null | undefined
  localGitOptions: HostedReviewLocalGitOptions
  options: BranchReviewOptions
}

type SourceProject = Awaited<ReturnType<typeof resolveReviewSourceProject>>

function glabErrorText(error: unknown): string {
  const detail = extractExecError(error)
  return [detail.stderr, detail.stdout, error instanceof Error ? error.message : ''].join('\n')
}

function mayMeanProjectAccessChanged(error: unknown): boolean {
  const text = glabErrorText(error)
  const { type } = classifyGlabError(text)
  return (
    type === 'not_found' || type === 'permission_denied' || /HTTP\s+401|unauthorized/i.test(text)
  )
}

async function fetchMergeRequest(lookup: BranchMergeRequestLookup, iid: number) {
  const { repoPath, projectRef, connectionId, localGitOptions } = lookup
  const { stdout } = await glabExecFileAsync(
    [
      'api',
      ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
      `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}?with_merge_status_recheck=true`
    ],
    glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
  )
  const raw: Parameters<typeof mapMRInfo>[0] & {
    target_project_id?: number
    project_id?: number
    source_project_id?: number
    source_branch?: string
    diff_refs?: unknown
  } = JSON.parse(stdout)
  const pipelineStatus = derivePipelineStatus(raw.head_pipeline ?? raw.pipeline ?? null)
  return { raw, info: { ...mapMRInfo(raw, pipelineStatus), projectRef } }
}

function inForkParent(
  lookup: BranchMergeRequestLookup,
  parent: ForkParent
): BranchMergeRequestLookup {
  return { ...lookup, projectRef: { host: lookup.projectRef.host, path: parent.path } }
}

/** Compare and rebase put a review's base on origin's remote, where a parent's branch may be stale. */
function withholdParentBase(lookup: BranchMergeRequestLookup, info: MRInfo): MRInfo {
  return lookup.projectRef.path === lookup.originPath ? info : { ...info, baseRefName: undefined }
}

/** Reads a linked number from origin, then from the parent of that fork when origin has no such number. */
async function findLinkedMergeRequest(
  lookup: BranchMergeRequestLookup,
  iid: number
): Promise<MRInfo> {
  const { repoPath, projectRef, connectionId, localGitOptions, options } = lookup
  const answerKey = `!${iid}`
  const readInParent = async (parent: ForkParent): Promise<MRInfo | null> => {
    try {
      const parentLookup = inForkParent(lookup, parent)
      const { info } = await fetchMergeRequest(parentLookup, iid)
      parent.answered.set(answerKey, true)
      return withholdParentBase(parentLookup, info)
    } catch {
      parent.answered.delete(answerKey)
      return null
    }
  }
  const known = options.userRefresh
    ? undefined
    : peekForkParent(repoPath, projectRef, connectionId, localGitOptions)
  const remembered = known?.answered.get(answerKey) ? await readInParent(known) : null
  if (remembered) {
    return remembered
  }
  try {
    return (await fetchMergeRequest(lookup, iid)).info
  } catch (error) {
    if (classifyGlabError(glabErrorText(error)).type !== 'not_found') {
      throw error
    }
    const parent = await readReviewProjectIdentity(
      repoPath,
      projectRef,
      connectionId,
      localGitOptions
    ).then(
      (identity) => identity.parent,
      () => undefined
    )
    const inParent = parent && (await readInParent(parent))
    if (!inParent) {
      throw error
    }
    return inParent
  }
}

/** Finds the merge request by where the branch pushes, retrying once if a cached project id went stale. */
async function findMergeRequestOfBranch(lookup: BranchMergeRequestLookup): Promise<MRInfo | null> {
  const { repoPath, projectRef, connectionId, localGitOptions, options } = lookup
  const source = await getReviewBranchSource(
    repoPath,
    lookup.branchName,
    connectionId,
    localGitOptions,
    options.userRefresh
  )
  const readSourceProject = (urls: string[], isRetry: boolean): Promise<SourceProject> =>
    resolveReviewSourceProject({
      repoPath,
      target: projectRef,
      urls,
      connectionId,
      localGitOptions,
      force: options.userRefresh || isRetry
    })
  for (const isRetry of [false, true]) {
    const sourceProject = await readSourceProject(source.urls, isRetry)
    const discover = (target: BranchMergeRequestLookup) =>
      discoverBranchReview(target, source, sourceProject, (urls) =>
        readSourceProject(urls, isRetry)
      )
    try {
      const { forkParent } = sourceProject
      return forkParent
        ? await findInForkOrParent(lookup, forkParent, discover)
        : await findInProject(lookup, discover)
    } catch (error) {
      if (
        isRetry ||
        error instanceof ForkParentUnavailableError ||
        classifyGlabError(glabErrorText(error)).type !== 'not_found'
      ) {
        throw error
      }
      forgetReviewProjectIdentity(repoPath, sourceProject.project, connectionId, localGitOptions)
    }
  }
  return null
}

type DiscoverReview = (target: BranchMergeRequestLookup) => Promise<GitLabBranchReview | null>

/** Origin has no merge request to show and its parent could not be read, so neither is confirmed. */
class ForkParentUnavailableError extends Error {}

async function findInProject(
  lookup: BranchMergeRequestLookup,
  discover: DiscoverReview
): Promise<MRInfo | null> {
  const candidate = await discover(lookup)
  return candidate && (await readVisibleMergeRequest(lookup, candidate))
}

/** An open merge request in the fork wins; otherwise the parent is asked, and the fork's completed one is kept. */
async function findInForkOrParent(
  lookup: BranchMergeRequestLookup,
  parent: ForkParent,
  discover: DiscoverReview
): Promise<MRInfo | null> {
  const { branchName } = lookup
  let parentAnswer: Promise<{ review: MRInfo | null; error: unknown }> | undefined
  const askParent = () =>
    (parentAnswer ??= findInProject(inForkParent(lookup, parent), discover).then(
      (review) => ({ review, error: null }),
      (error: unknown) => ({ review: null, error })
    ))
  if (parent.answered.get(branchName)) {
    const { review } = await askParent()
    if (review) {
      return review
    }
    parent.answered.delete(branchName)
  }
  const candidate = await discover(lookup)
  const own = candidate && (await readVisibleMergeRequest(lookup, candidate))
  if (own && (isActiveGitLabReview(candidate) || parent.answered.get(branchName) === false)) {
    return own
  }
  const { review, error } = await askParent()
  if (review && (!own || (review.state !== 'closed' && review.state !== 'merged'))) {
    parent.answered.set(branchName, true)
    return review
  }
  if (own) {
    parent.answered.set(branchName, false)
    return own
  }
  if (error) {
    throw new ForkParentUnavailableError(glabErrorText(error), { cause: error })
  }
  return null
}

/** Looks under the branch's push name, then under the differently named branch it tracks. */
async function discoverBranchReview(
  { repoPath, projectRef, originPath, connectionId, localGitOptions }: BranchMergeRequestLookup,
  source: GitReviewBranchSource,
  sourceProject: SourceProject,
  readSourceProject: (urls: string[]) => Promise<SourceProject>
): Promise<GitLabBranchReview | null> {
  const discover = createGitLabBranchDiscovery({
    repoPath,
    project: projectRef,
    sourceProjectId: sourceProject.id,
    connectionId,
    localGitOptions
  })
  const candidate = await discover(source.branchName)
  if (candidate || !source.trackedBranchName || !source.trackedUrls) {
    return candidate
  }
  const readDefaultBranch = () =>
    source.remoteName === 'origin'
      ? getRepoDefaultBranchName(repoPath, connectionId, localGitOptions)
      : getRemoteHeadBranchName(repoPath, source.remoteName, connectionId, localGitOptions)
  const trackedProject = await readSourceProject(source.trackedUrls)
  // A branch that only tracks the default branch does not own that branch's merge requests.
  const tracksDefaultBranch =
    source.trackedBranchName === (await readDefaultBranch()) &&
    trackedProject.project.path === originPath
  if (trackedProject.id !== sourceProject.id || tracksDefaultBranch) {
    return null
  }
  const tracked = await discover(source.trackedBranchName)
  if (
    tracked &&
    tracked.source_project_id === tracked.target_project_id &&
    tracked.source_branch === (await readDefaultBranch())
  ) {
    return null
  }
  return tracked
}

/** Reads the found merge request in full; null when it no longer describes this branch. */
async function readVisibleMergeRequest(
  lookup: BranchMergeRequestLookup,
  candidate: GitLabBranchReview
): Promise<MRInfo | null> {
  const { repoPath, branchName, projectRef, connectionId, localGitOptions, options } = lookup
  try {
    const { info, raw } = await fetchMergeRequest(lookup, candidate.iid)
    if (
      info.number !== candidate.iid ||
      raw.source_project_id !== candidate.source_project_id ||
      raw.target_project_id !== candidate.target_project_id ||
      raw.source_branch !== candidate.source_branch
    ) {
      throw new Error('GitLab merge request identity changed during lookup')
    }
    // Why: the default-branch guard hides every non-open MR from its cached branch name, so it
    // runs before the stale check, which costs glab reads while holding an admission slot.
    const isHidden =
      (await shouldHideNonOpenReviewOnDefaultBranch({
        state: info.state,
        reviewNumber: info.number,
        branchName,
        repoPath,
        connectionId,
        localGitOptions
      })) ||
      (await isStaleCompletedImplicitMR({
        repoPath,
        project: projectRef,
        info,
        raw,
        currentHeadOid: options.currentHeadOid,
        connectionId,
        localGitOptions,
        userRefresh: options.userRefresh
      }))
    return isHidden ? null : withholdParentBase(lookup, info)
  } catch (error) {
    if (mayMeanProjectAccessChanged(error)) {
      forgetMergedMRCommitMembership({
        targetProjectId: candidate.target_project_id,
        repoPath,
        project: projectRef,
        connectionId,
        localGitOptions
      })
    }
    throw error
  }
}

/** Preserve lookup failures as unavailable rather than confirmed missing reviews. */
export function getMergeRequestForBranchOrThrow(
  repoPath: string,
  branch: string,
  linkedMRIid?: number | null,
  connectionId?: string | null,
  options: BranchReviewOptions = {}
): Promise<MRInfo | null> {
  return getMergeRequestForBranch(repoPath, branch, linkedMRIid, connectionId, options, true)
}
