import type { GitReviewBranchSource } from '../../../shared/git/remotes/git-review-branch-source'
import { parseRemoteProjectRefCandidate, normalizeGitLabHost } from '../projects/project-ref-parser'
import { isUnresolvedSshHostAlias } from '../../../shared/git/remotes/git-remote-host-alias'
import { readReviewProjectIdentity } from './review-project-identity'
import {
  getGlabHostsForSshHost,
  type LocalGitExecOptions
} from '../projects/gitlab-known-host-probe'
import {
  isSshTransportRemote,
  resolveGitLabRemoteProjectPath,
  resolveGitLabSshAliasProjectRef
} from '../projects/glab-ssh-project-ref'
import type { ProjectRef } from '../projects/project-ref-parser'

export async function resolveReviewSourceProject(args: {
  repoPath: string
  target: ProjectRef
  urls: GitReviewBranchSource['urls']
  connectionId?: string | null
  localGitOptions: LocalGitExecOptions
  force?: boolean
}): Promise<{ project: ProjectRef; id: number }> {
  let source: { project: ProjectRef; id: number } | undefined
  const seen = new Set<string>()
  const projects: ProjectRef[] = []
  for (const url of args.urls) {
    const candidate = parseRemoteProjectRefCandidate(url)
    if (!candidate) {
      throw new Error('Review source is unavailable')
    }
    const resolution = isSshTransportRemote(url)
      ? await resolveGitLabSshAliasProjectRef(
          candidate,
          args.repoPath,
          args.connectionId,
          args.localGitOptions
        )
      : { project: candidate, settled: true }
    if (!resolution.settled || !resolution.project) {
      throw new Error('Review source alias is unresolved')
    }
    const resolvedCandidate = resolution.project
    const http = /^https?:\/\//i.test(url.trim())
    const targetHost = normalizeGitLabHost(args.target.host)
    const host = normalizeGitLabHost(resolvedCandidate.host)
    const matches = http
      ? host === targetHost
      : host === targetHost.replace(/:\d+$/, '') ||
        getGlabHostsForSshHost(host, args.connectionId, args.localGitOptions).includes(targetHost)
    if (!matches) {
      if (!http && isUnresolvedSshHostAlias(resolvedCandidate.host)) {
        throw new Error('Review source alias is unresolved')
      }
      continue
    }
    projects.push(
      resolveGitLabRemoteProjectPath(
        { host: args.target.host, path: resolvedCandidate.path },
        url,
        args.connectionId,
        args.localGitOptions
      )
    )
  }
  for (const project of projects) {
    const key = `${project.host}\0${project.path}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const identity = await readReviewProjectIdentity(
      args.repoPath,
      project,
      args.connectionId,
      args.localGitOptions,
      args.force
    )
    if (source && source.id !== identity.id) {
      throw new Error('Review source has multiple projects')
    }
    source ??= { project: { ...project, path: identity.path }, id: identity.id }
  }
  if (!source) {
    throw new Error('Review source is unavailable')
  }
  return source
}
