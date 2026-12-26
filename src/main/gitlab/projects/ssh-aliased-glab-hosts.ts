import { normalizeGitLabHost, type ProjectRef } from './project-ref-parser'

// Shared by every execution context, since naming a host glab would infer anyway changes nothing.
const sshAliasedHosts = new Set<string>()

/** glab reads only exact `Host` entries of `~/.ssh/config`, so for these hosts its own inference can pick another one. */
export function rememberSshAliasedGlabHost(host: string): void {
  // glab may know a ported host only without its port; its ssh_host mapping pins the others.
  if (!/:\d+$/.test(host)) {
    sshAliasedHosts.add(normalizeGitLabHost(host))
  }
}

export function isSshAliasedGlabHost(host: string): boolean {
  return sshAliasedHosts.has(normalizeGitLabHost(host))
}

export function clearSshAliasedGlabHosts(): void {
  sshAliasedHosts.clear()
}

/** glab ignores GITLAB_HOST=gitlab.com and looks up a bare -R path on the checkout's host; only a URL names it. */
export function glabRepoFlag(projectRef: ProjectRef): string {
  return projectRef.host === 'gitlab.com' && isSshAliasedGlabHost(projectRef.host)
    ? `https://gitlab.com/${projectRef.path}`
    : projectRef.path
}
