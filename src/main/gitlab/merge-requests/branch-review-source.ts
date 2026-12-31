import type { GitReviewBranchSource } from '#shared/git/remotes/git-review-branch-source'
import { parseRemoteProjectRefCandidate, normalizeGitLabHost } from '../projects/project-ref-parser'
import { isUnresolvedSshHostAlias } from '#shared/git/remotes/git-remote-host-alias'
import { resolveSshRemoteEndpoint } from '../../git/remotes/ssh-alias-remote'
import { readReviewProjectIdentity, type ForkParent } from './review-project-identity'
import { resolveGitLabRemoteProjectPath } from '../projects/glab-remote-web-origin'
import {
  getGlabHostsForSshHost,
  type LocalGitExecOptions
} from '../projects/gitlab-known-host-probe'
import { matchProjectSshUrl } from '../projects/glab-ssh-project-ref'
import { classifyGlabError } from '../requests/glab-error-classification'
import { errorMessage } from '#shared/errors/error-message'
import { rememberSshAliasedGlabHost } from '../projects/ssh-aliased-glab-hosts'
import type { ProjectRef } from '../projects/project-ref-parser'

/** An alias to a custom SSH port, where another forge can share the GitLab hostname. */
type CustomPortAlias = { name: string; host: string; port: number }

type ReviewSourceProject = {
  project: ProjectRef
  id: number
  /** Set when the source is the target project itself and that is a fork. */
  forkParent?: ForkParent
}

export async function resolveReviewSourceProject(args: {
  repoPath: string
  target: ProjectRef
  urls: GitReviewBranchSource['urls']
  connectionId?: string | null
  localGitOptions: LocalGitExecOptions
  force?: boolean
}): Promise<ReviewSourceProject> {
  let source: ReviewSourceProject | undefined
  const seen = new Set<string>()
  const projects: { project: ProjectRef; alias?: CustomPortAlias; isFallback: boolean }[] = []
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
    let alias: CustomPortAlias | undefined
    if (!isTargetHost(host) && !args.connectionId) {
      const ssh = await resolveSshRemoteEndpoint(args.repoPath, url, args.localGitOptions)
      host = (ssh?.hostname && parseRemoteProjectRefCandidate(url, ssh.hostname)?.host) || host
      if (isTargetHost(host)) {
        rememberSshAliasedGlabHost(targetHost)
        if (ssh && ssh.port !== 22 && host !== 'gitlab.com') {
          alias = { name: candidate.host, host, port: ssh.port }
        }
      }
    }
    if (!isTargetHost(host)) {
      if (!http && [candidate.host, host].every(isUnresolvedSshHostAlias)) {
        throw new Error('Review source alias is unresolved')
      }
      continue
    }
    projects.push({
      project: resolveGitLabRemoteProjectPath(
        { host: args.target.host, path: candidate.path },
        url,
        args.repoPath,
        args.connectionId,
        args.localGitOptions
      ),
      alias,
      isFallback: host !== candidate.host && !isUnresolvedSshHostAlias(candidate.host)
    })
  }
  // A push mirror behind a dotted alias can be on an account that glab cannot read.
  const preferred = projects.filter(({ isFallback }) => !isFallback)
  for (const { project, alias } of preferred.length > 0 ? preferred : projects) {
    const key = [project.host, project.path, alias?.name, alias?.port].join('\0')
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
    ).catch((error: unknown) => {
      if (alias && classifyGlabError(errorMessage(error)).type === 'not_found') {
        return null
      }
      throw error
    })
    const onTargetHost =
      !alias ||
      (identity?.sshUrl && matchProjectSshUrl(identity.sshUrl, alias.host, alias.port) !== null)
    if (!identity || !onTargetHost) {
      if (alias && isUnresolvedSshHostAlias(alias.name)) {
        throw new Error('Review source alias is unresolved')
      }
      continue
    }
    if (source && source.id !== identity.id) {
      throw new Error('Review source has multiple projects')
    }
    source ??= { project: { ...project, path: identity.path }, id: identity.id }
    if (project.path === args.target.path) {
      source.forkParent = identity.parent
    }
  }
  if (!source) {
    throw new Error('Review source is unavailable')
  }
  return source
}
