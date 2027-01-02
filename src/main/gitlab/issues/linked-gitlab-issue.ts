import type { GitLabIssueInfo } from '../../../shared/gitlab/gitlab-types'
import { foldComparableGitLabHost } from '../../../shared/git/remotes/git-remote-host-alias'
import { assertRemoteUrlReadable } from '../../git/remotes/remote-url-probe'
import { parseGitLabIssueOrMRLink } from '../../../shared/new-workspace/gitlab-links'
import type { WorkspaceAttachment } from '../../../shared/worktree/types'
import { getGlabKnownHosts, type LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import {
  getProjectRefForRemote,
  getProjectResolutionForRemote
} from '../projects/gitlab-project-ref-resolution'
import { resolveGitLabRemoteProjectPath } from '../projects/glab-remote-web-origin'
import type { ProjectRef, ProjectRefResolution } from '../projects/project-ref-parser'
import { getIssue } from './gitlab-issue-queries'

type LinkedGitLabIssue = {
  issue: GitLabIssueInfo | null
  project?: string
}

function comparableHost(project: ProjectRef): string {
  return foldComparableGitLabHost(project.host.replace(/:\d+$/, ''))
}

function isSameProject(a: ProjectRef | null, b: ProjectRef | null): boolean {
  return (
    a !== null &&
    b !== null &&
    comparableHost(a) === comparableHost(b) &&
    a.path.toLowerCase() === b.path.toLowerCase()
  )
}

/** Two explicit web ports are two GitLab servers. A missing port says nothing: SSH remotes never name one. */
function hasOtherWebPort(a: ProjectRef, b: ProjectRef): boolean {
  const [portA, portB] = [a, b].map(({ host }) => /:\d+$/.exec(host)?.[0])
  return portA !== undefined && portB !== undefined && portA !== portB
}

function issueProject(
  url: string | undefined,
  number: number,
  repoPath: string,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
): ProjectRef | null {
  const link = url ? parseGitLabIssueOrMRLink(url) : null
  return url && link?.type === 'issue' && link.number === number
    ? resolveGitLabRemoteProjectPath(link.slug, url, repoPath, connectionId, localGitOptions)
    : null
}

/** Whether a bare `#number` written in this checkout means the linked issue: GitLab reads it in origin's project. */
export async function isLinkedGitLabIssueInOriginProject(
  repoPath: string,
  number: number,
  linkedItems: readonly (WorkspaceAttachment | null | undefined)[],
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<boolean> {
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions)
  const linked = linkedItems
    .map((item) =>
      item?.provider === 'gitlab'
        ? issueProject(item.url, number, repoPath, connectionId, localGitOptions)
        : null
    )
    .find((project) => project !== null)
  const hasUnreadableLink = linkedItems.some(
    (item) =>
      item?.provider === 'gitlab' && item.type === 'issue' && item.number === number && item.url
  )
  if (!linked && hasUnreadableLink) {
    // A link in an old or unknown form can name another project, so it is not a number-only link.
    return false
  }
  // The saved link proves its host is GitLab, even when glab is missing or signed out.
  const hosts = linked ? [...knownHosts, linked.host.replace(/:\d+$/, '')] : knownHosts
  const resolveRemote = (remote: string): Promise<ProjectRefResolution> =>
    getProjectResolutionForRemote(repoPath, remote, hosts, connectionId, localGitOptions)
  const { project: origin } = await resolveRemote('origin')
  let target: ProjectRef | null = linked ?? null
  if (!target) {
    // A link without a URL is looked up in upstream first, as in getLinkedGitLabIssue.
    // It reports a timed-out read as no project, so throw on that first: it must not count as origin.
    await assertRemoteUrlReadable({ repoPath, connectionId, ...localGitOptions }, 'upstream')
    const upstream = await resolveRemote('upstream')
    target = upstream.settled ? (upstream.project ?? origin) : null
  }
  if (!origin || !target || hasOtherWebPort(target, origin)) {
    return false
  }
  if (isSameProject(target, origin)) {
    return true
  }
  if (!linked || comparableHost(linked) !== comparableHost(origin)) {
    return false
  }
  // Origin can hold a project's old name; GitLab answers with the current one.
  const issue = await getIssue(repoPath, number, connectionId, localGitOptions, origin)
  return isSameProject(
    linked,
    issueProject(issue?.url, number, repoPath, connectionId, localGitOptions)
  )
}

/** `undefined` when the linked issue belongs to a project that is not a remote of this checkout. */
export async function getLinkedGitLabIssue(
  repoPath: string,
  number: number,
  linkedItems: readonly (WorkspaceAttachment | null | undefined)[],
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<LinkedGitLabIssue | undefined> {
  const knownHosts = await getGlabKnownHosts(connectionId, localGitOptions)
  const [upstream, origin] = await Promise.all(
    ['upstream', 'origin'].map((remote) =>
      getProjectRefForRemote(repoPath, remote, knownHosts, connectionId, localGitOptions)
    )
  )
  const projectOf = (url: string | undefined): ProjectRef | null =>
    issueProject(url, number, repoPath, connectionId, localGitOptions)
  const read = (project?: ProjectRef): Promise<GitLabIssueInfo | null> =>
    getIssue(repoPath, number, connectionId, localGitOptions, project)

  const answers = [{ remote: upstream ?? origin, issue: await read() }]
  // GitLab answers for a renamed project with its current name, so a remote may have the old one.
  const answerFrom = (project: ProjectRef | null): (typeof answers)[number] | undefined =>
    answers.find(
      ({ remote, issue }) =>
        isSameProject(remote, project) || isSameProject(projectOf(issue?.url), project)
    )
  const linked =
    linkedItems
      .map((item) => (item?.provider === 'gitlab' ? projectOf(item.url) : null))
      .find((project) => project !== null) ?? null

  let answer = linked ? answerFrom(linked) : answers[0]
  if (linked && !answer && upstream && origin) {
    answers.push({ remote: origin, issue: await read(origin) })
    answer = answerFrom(linked)
  }
  // The link itself can also be older than its project's rename.
  if (linked && !answer && origin && comparableHost(linked) === comparableHost(origin)) {
    answer = answerFrom(projectOf((await read(linked))?.url))
  }
  if (!answer) {
    return undefined
  }
  const { issue, remote } = answer
  if (!remote || !origin || isSameProject(remote, origin)) {
    return { issue }
  }
  // Merge requests open in origin's project, and a project path only works on the same GitLab.
  return comparableHost(remote) === comparableHost(origin)
    ? { issue, project: (projectOf(issue?.url) ?? remote).path }
    : undefined
}
