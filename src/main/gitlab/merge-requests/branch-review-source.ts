import type { GitReviewBranchSource } from '#shared/git/remotes/git-review-branch-source'
import { parseRemoteProjectRefCandidate, normalizeGitLabHost } from '../projects/project-ref-parser'
import { isUnresolvedSshHostAlias } from '#shared/git/remotes/git-remote-host-alias'
import { resolveSshRemoteEndpoint } from '../../git/remotes/ssh-alias-remote'
import { readReviewProjectIdentity } from './review-project-identity'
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

type ReviewSourceArgs = {
  repoPath: string
  target: ProjectRef
  urls: GitReviewBranchSource['urls']
  connectionId?: string | null
  localGitOptions: LocalGitExecOptions
  force?: boolean
}

type SourceCandidate = { project: ProjectRef; alias?: CustomPortAlias; isFallback: boolean }
type SourceProject = { project: ProjectRef; id: number }
type SourceIdentity = Awaited<ReturnType<typeof readReviewProjectIdentity>>

/** The project a remote URL names on the target's GitLab host; null when it is on another host. */
async function findSourceCandidate(
  args: ReviewSourceArgs,
  url: string
): Promise<SourceCandidate | null> {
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
    return null
  }
  return {
    project: resolveGitLabRemoteProjectPath(
      { host: args.target.host, path: candidate.path },
      url,
      args.repoPath,
      args.connectionId,
      args.localGitOptions
    ),
    alias,
    isFallback: host !== candidate.host && !isUnresolvedSshHostAlias(candidate.host)
  }
}

/** Asks GitLab for the project; null when a custom SSH port leads to another forge. */
async function readSourceIdentity(
  args: ReviewSourceArgs,
  { project, alias }: SourceCandidate
): Promise<SourceIdentity | null> {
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
  if (identity && onTargetHost) {
    return identity
  }
  if (alias && isUnresolvedSshHostAlias(alias.name)) {
    throw new Error('Review source alias is unresolved')
  }
  return null
}

export async function resolveReviewSourceProject(args: ReviewSourceArgs): Promise<SourceProject> {
  let source: SourceProject | undefined
  const seen = new Set<string>()
  const candidates: SourceCandidate[] = []
  for (const url of args.urls) {
    const candidate = await findSourceCandidate(args, url)
    if (candidate) {
      candidates.push(candidate)
    }
  }
  // A push mirror behind a dotted alias can be on an account that glab cannot read.
  const preferred = candidates.filter(({ isFallback }) => !isFallback)
  for (const candidate of preferred.length > 0 ? preferred : candidates) {
    const { project, alias } = candidate
    const key = [project.host, project.path, alias?.name, alias?.port].join('\0')
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const identity = await readSourceIdentity(args, candidate)
    if (!identity) {
      continue
    }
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
