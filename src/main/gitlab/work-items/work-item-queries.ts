import type { ClassifiedError } from '../../../shared/errors/classified-error'
import type {
  GitLabPagedResult,
  GitLabTodo,
  GitLabWorkItem,
  MRListState
} from '../../../shared/gitlab/gitlab-types'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import { mapIssueToWorkItem, mapMRToWorkItem } from '../requests/gitlab-response-mapping'
import { acquire, release } from '../requests/glab-request-admission'
import {
  classifyListFetchError,
  isGlabSignedOutFailure,
  isRejectedGlabToken
} from '../requests/glab-error-classification'
import { isWslDistroNotRunningRefusal } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { getGlabKnownHosts, type LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import { resolveAuthorizedGlabProjectRef } from '../projects/glab-host-trust'
import { resolveGitLabRemoteProjectPath } from '../projects/glab-remote-web-origin'
import {
  getProjectRef,
  glabHostnameArgs,
  glabProjectExecOptions,
  glabRepoExecOptions
} from '../projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { parseGlabJsonList } from '../requests/glab-api-response'
import { resolveIssueSource } from '../issues/gitlab-issue-source-resolution'
import type { ProjectRef } from '../projects/project-ref-parser'
import { encodedProject } from '../projects/project-path-encoding'
import type { IssueListState } from '../issues/gitlab-issue-queries'
import { gitLabSearchParam } from '../requests/gitlab-search-param'
import { listMergeRequests } from '../merge-requests/merge-request-list'

export async function getWorkItemByProjectRef(
  repoPath: string,
  projectRef: ProjectRef,
  iid: number,
  type: 'issue' | 'mr',
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  options: { stripSubfolder?: boolean } = {}
): Promise<GitLabWorkItem | null> {
  const authorized = await resolveAuthorizedGlabProjectRef(
    repoPath,
    projectRef,
    connectionId,
    localGitOptions,
    { refreshOnMiss: true }
  )
  if (!authorized) {
    return null
  }
  const authorizedRef = options.stripSubfolder
    ? resolveGitLabRemoteProjectPath(
        authorized,
        `https://${authorized.host}/${authorized.path}`,
        repoPath,
        connectionId,
        localGitOptions
      )
    : authorized
  await acquire()
  try {
    const resource = type === 'mr' ? 'merge_requests' : 'issues'
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        // Pasted hosts are authoritative; cwd remotes must not redirect them.
        ...(authorizedRef.host ? ['--hostname', authorizedRef.host] : []),
        `projects/${encodedProject(authorizedRef.path)}/${resource}/${iid}`
      ],
      glabRepoExecOptions(repoPath, connectionId, localGitOptions)
    )
    const data = JSON.parse(stdout)
    if (type === 'mr') {
      return mapMRToWorkItem(data, authorizedRef.path, authorizedRef)
    }
    return mapIssueToWorkItem(data, authorizedRef.path, authorizedRef)
  } catch (error) {
    if (classifyListFetchError(error).type === 'not_found') {
      return null
    }
    throw error
  } finally {
    release()
  }
}

function mrStateToIssueState(state: MRListState): IssueListState | null {
  // Issues have no merged state; null omits the issue half entirely.
  switch (state) {
    case 'opened':
      return 'opened'
    case 'closed':
      return 'closed'
    case 'all':
      return 'all'
    case 'merged':
      return null
  }
}

// Projects can disable issues or merge requests individually (HTTP 403/404) while the token stays valid.
function isGitLabFeatureUnavailableError(error: ClassifiedError): boolean {
  return (
    error.type === 'not_found' ||
    (error.type === 'permission_denied' && !isRejectedGlabToken(error.message))
  )
}

function combineWorkItemErrors(
  issueState: IssueListState | null,
  mrError: ClassifiedError | undefined,
  issueError: ClassifiedError | undefined
): ClassifiedError | undefined {
  if (issueState === null || (mrError && issueError)) {
    return mrError
  }
  const partialError = mrError ?? issueError
  return partialError && !isGitLabFeatureUnavailableError(partialError) ? partialError : undefined
}

export async function listWorkItems(
  repoPath: string,
  state: MRListState = 'opened',
  page = 1,
  perPage = 20,
  preference?: IssueSourcePreference,
  query?: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabPagedResult<GitLabWorkItem>> {
  const issueState = mrStateToIssueState(state)
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions)
  const { source: projectRef } = await resolveIssueSource(
    repoPath,
    preference,
    knownHosts,
    connectionId,
    localGitOptions
  )
  if (!projectRef) {
    return {
      items: [],
      page,
      perPage,
      totalCount: 0,
      totalPages: 0,
      error: {
        type: 'not_found',
        message: 'No GitLab project found for this repository.'
      }
    }
  }
  // Read raw issue API data to preserve updated_at for the combined sort; fetch both halves concurrently.
  const [mrs, issues] = await Promise.all([
    listMergeRequests(
      repoPath,
      state,
      page,
      perPage,
      preference,
      query,
      connectionId,
      localGitOptions
    ),
    issueState === null
      ? Promise.resolve({
          items: [] as GitLabWorkItem[],
          error: undefined as ClassifiedError | undefined
        })
      : fetchIssuesAsWorkItems(
          repoPath,
          projectRef,
          issueState,
          page,
          perPage,
          query,
          connectionId,
          localGitOptions
        )
  ])
  const merged = [...mrs.items, ...issues.items].sort((a, b) =>
    (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
  )
  const error = combineWorkItemErrors(issueState, mrs.error, issues.error)
  return {
    items: merged,
    page,
    perPage,
    // Cross-type totals are approximate because GitLab cannot paginate MR/issue unions.
    totalCount: mrs.totalCount,
    totalPages: mrs.totalPages,
    ...(error ? { error } : {})
  }
}

export async function fetchIssuesAsWorkItems(
  repoPath: string,
  projectRef: ProjectRef,
  state: IssueListState,
  page: number,
  perPage: number,
  query?: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ items: GitLabWorkItem[]; error: ClassifiedError | undefined }> {
  await acquire()
  try {
    const stateParam = state === 'all' ? '' : `&state=${state}`
    const searchParam = gitLabSearchParam(query, '#', projectRef)
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions),
        `projects/${encodedProject(projectRef.path)}/issues?page=${page}&per_page=${perPage}&order_by=updated_at&sort=desc${stateParam}${searchParam}`
      ],
      glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
    )
    const data = parseGlabJsonList<Parameters<typeof mapIssueToWorkItem>[0]>(stdout)
    return {
      items: data.map((d) => mapIssueToWorkItem(d, projectRef.path, projectRef)),
      error: undefined
    }
  } catch (err) {
    return {
      items: [],
      error: classifyListFetchError(err)
    }
  } finally {
    release()
  }
}

/** Todos are user-scoped; repoPath satisfies IPC validation rather than selecting their project. */
export async function listTodos(
  repoPath: string,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabTodo[]> {
  const projectRef = await getProjectRef(
    repoPath,
    await getGlabKnownHosts(connectionId, localGitOptions),
    connectionId,
    localGitOptions
  )
  if (connectionId && !projectRef) {
    return []
  }
  await acquire()
  try {
    // Bound the cross-project snapshot to the highest-priority todos.
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        ...(projectRef
          ? glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions)
          : []),
        'todos?state=pending&per_page=50'
      ],
      glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
    )
    type RESTTodo = {
      id?: number
      action_name?: string
      target_type?: string
      target?: {
        iid?: number
        title?: string
        web_url?: string
      } | null
      target_url?: string
      author?: { username?: string | null; avatar_url?: string | null } | null
      project?: { path_with_namespace?: string } | null
      updated_at?: string
      state?: string
    }
    const data = parseGlabJsonList<RESTTodo>(stdout)
    return data.map<GitLabTodo>((t) => ({
      id: t.id ?? 0,
      actionName: t.action_name ?? '',
      targetType: t.target_type ?? '',
      targetIid: typeof t.target?.iid === 'number' ? t.target.iid : null,
      targetTitle: t.target?.title ?? '',
      targetUrl: t.target_url ?? t.target?.web_url ?? '',
      projectPath: t.project?.path_with_namespace ?? '',
      authorUsername: t.author?.username ?? '',
      authorAvatarUrl: t.author?.avatar_url ?? '',
      updatedAt: t.updated_at ?? '',
      state: t.state === 'done' ? 'done' : 'pending'
    }))
  } catch (err) {
    // Signed out still reads as no todos; anything else must not pass for "all caught up".
    if (isGlabSignedOutFailure(err)) {
      return []
    }
    // A stopped-distro refusal keeps its text: it is the contract the Retry copy rests on.
    throw isWslDistroNotRunningRefusal(err)
      ? err
      : new Error(classifyListFetchError(err, 'todos').message)
  } finally {
    release()
  }
}
