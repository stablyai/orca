import { normalizeGitLabHost, type ProjectRef } from './project-ref-parser'

// Shared by every execution context, since naming a host glab would infer anyway changes nothing.
const sshAliasedHosts = new Set<string>()

/** glab reads only exact `Host` entries of `~/.ssh/config`, so for these hosts its own inference can pick another one. */
export function rememberSshAliasedGlabHost(host: string): void {
  // glab may know a ported host only without its port; its ssh_host mapping pins the others.
  if (!/:\d+$/.test(host)) {
    pinGlabHost(host)
  }
}

/** Names this exact glab login on every call, because glab would otherwise use its default host. */
export function pinGlabHost(host: string): void {
  sshAliasedHosts.add(normalizeGitLabHost(host))
}

export function isSshAliasedGlabHost(host: string): boolean {
  return sshAliasedHosts.has(normalizeGitLabHost(host))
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
  gitLabSshAliases.clear()
}

/** glab ignores GITLAB_HOST=gitlab.com and looks up a bare -R path on the checkout's host; only a URL names it. */
export function glabRepoFlag(projectRef: ProjectRef): string {
  return projectRef.host === 'gitlab.com' && isSshAliasedGlabHost(projectRef.host)
    ? `https://gitlab.com/${projectRef.path}`
    : projectRef.path
}
