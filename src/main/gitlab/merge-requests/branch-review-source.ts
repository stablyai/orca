import type { GitReviewBranchSource } from '../../../shared/git/remotes/git-review-branch-source'
import { parseRemoteProjectRefCandidate, normalizeGitLabHost } from '../projects/project-ref-parser'
import { isUnresolvedSshHostAlias } from '../../../shared/git/remotes/git-remote-host-alias'
import { resolveSshRemoteHostname } from '../../git/remotes/ssh-alias-remote'
import { readReviewProjectIdentity } from './review-project-identity'
import { resolveGitLabRemoteProjectPath } from '../projects/glab-remote-web-origin'
import {
  getGlabHostsForSshHost,
  type LocalGitExecOptions
} from '../projects/gitlab-known-host-probe'
import { rememberSshAliasedGlabHost } from '../projects/ssh-aliased-glab-hosts'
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
    const http = /^https?:\/\//i.test(url.trim())
    const targetHost = normalizeGitLabHost(args.target.host)
    const isTargetHost = (host: string): boolean =>
      http
        ? host === targetHost
        : host === targetHost.replace(/:\d+$/, '') ||
          getGlabHostsForSshHost(host, args.connectionId, args.localGitOptions).includes(targetHost)
    let { host } = candidate
    if (!isTargetHost(host) && !args.connectionId) {
      const sshHostname = await resolveSshRemoteHostname(args.repoPath, url, args.localGitOptions)
      host = (sshHostname && parseRemoteProjectRefCandidate(url, sshHostname)?.host) || host
      if (isTargetHost(host)) {
        rememberSshAliasedGlabHost(targetHost)
      }
    }
    if (!isTargetHost(host)) {
      if (!http && isUnresolvedSshHostAlias(host)) {
        throw new Error('Review source alias is unresolved')
      }
      continue
    }
    projects.push(
      resolveGitLabRemoteProjectPath(
        { host: args.target.host, path: candidate.path },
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
