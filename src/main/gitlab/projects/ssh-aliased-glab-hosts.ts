import type { GlabHostWebLocation } from './glab-auth-status-parsing'
import { normalizeGitLabHost, type ProjectRef } from './project-ref-parser'

// An explicit project pins only this authorized object in the glab context that checked it.
const authorizedProjects = new WeakMap<Pick<ProjectRef, 'host'>, string>()

export function rememberAuthorizedGlabProject(project: ProjectRef, runKey: string): void {
  authorizedProjects.set(project, `${runKey}\0${project.host}`)
}

export function isAuthorizedGlabProject(
  project: Pick<ProjectRef, 'host'>,
  runKey: string
): boolean {
  return authorizedProjects.get(project) === `${runKey}\0${project.host}`
}

// Shared by every execution context, since naming a host glab would infer anyway changes nothing.
const sshAliasedHosts = new Set<string>()
// Kept out of the shared host inventory, which also serves WSL repositories whose glab may hold an environment token.
const storedLogins = new Map<string, GlabHostWebLocation | undefined>()
// Outlives a preflight reset: calls already under way must not fall through to glab's default host.
const namedLoginHosts = new Set<string>()

/** glab reads only exact `Host` entries of `~/.ssh/config`, so for these hosts its own inference can pick another one. */
export function rememberSshAliasedGlabHost(host: string): void {
  // glab may know a ported host only without its port; its ssh_host mapping pins the others.
  if (!/:\d+$/.test(host)) {
    sshAliasedHosts.add(normalizeGitLabHost(host))
  }
}

/** Later calls where glab runs under this key name the host, because glab would otherwise use its default host. */
export function rememberStoredGlabLogin(
  host: string,
  runKey: string,
  location: GlabHostWebLocation | undefined
): void {
  const key = `${runKey}\0${normalizeGitLabHost(host)}`
  storedLogins.set(key, location)
  namedLoginHosts.add(key)
}

/** Naming gitlab.com would now send it an environment token; other hosts are refused without a login instead. */
export function stopNamingGitLabCom(runKey: string): void {
  namedLoginHosts.delete(`${runKey}\0gitlab.com`)
}

export function isStoredGlabLogin(host: string, runKey: string): boolean {
  return storedLogins.has(`${runKey}\0${normalizeGitLabHost(host)}`)
}

export function getStoredGlabLoginLocation(
  host: string,
  runKey: string
): GlabHostWebLocation | undefined {
  return storedLogins.get(`${runKey}\0${normalizeGitLabHost(host)}`)
}

export function isPinnedGlabHost(project: Pick<ProjectRef, 'host'>, runKey: string): boolean {
  const normalizedHost = normalizeGitLabHost(project.host)
  return (
    isAuthorizedGlabProject(project, runKey) ||
    sshAliasedHosts.has(normalizedHost) ||
    namedLoginHosts.has(`${runKey}\0${normalizedHost}`)
  )
}

/** Aliases that already led to a GitLab project, so a failed read of one must not pass for "not GitLab". */
const gitLabSshAliases = new Set<string>()

export function rememberGitLabSshAlias(executionKey: string, alias: string): void {
  gitLabSshAliases.add(`${executionKey}\0${alias}`)
}

export function isGitLabSshAlias(executionKey: string, alias: string): boolean {
  return gitLabSshAliases.has(`${executionKey}\0${alias}`)
}

export function clearSshAliasedGlabHosts(): void {
  sshAliasedHosts.clear()
  storedLogins.clear()
  gitLabSshAliases.clear()
}

/** glab ignores GITLAB_HOST=gitlab.com and looks up a bare -R path on the checkout's host; only a URL names it. */
export function glabRepoFlag(projectRef: ProjectRef, runKey: string): string {
  return projectRef.host === 'gitlab.com' && isPinnedGlabHost(projectRef, runKey)
    ? `https://gitlab.com/${projectRef.path}`
    : projectRef.path
}
