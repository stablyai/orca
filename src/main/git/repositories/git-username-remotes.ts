import { parseHostedRemote } from '../remotes/hosted-remote-url'
import { resolveSshAliasRemote } from '../remotes/ssh-alias-remote'

export type HostedRemoteContext = {
  repoPath: string
  wslDistro?: string
}

/** Whether a remote names GitHub directly or through an SSH config alias in the repository's runtime. */
export async function isGitHubHostedRemote(
  remoteUrl: string,
  context: HostedRemoteContext
): Promise<boolean> {
  const direct = parseHostedRemote(remoteUrl)
  if (direct) {
    return direct.provider === 'github'
  }
  const alias = await resolveSshAliasRemote(context.repoPath, remoteUrl, {
    wslDistro: context.wslDistro
  })
  return alias?.provider === 'github'
}

export function getRemoteNameFromRef(shortRef: string, remotes: readonly string[]): string {
  const sortedRemotes = [...remotes].sort((a, b) => b.length - a.length)
  return sortedRemotes.find((remote) => shortRef.startsWith(`${remote}/`)) ?? ''
}

export function getDefaultBranchName(shortRef: string, remoteName: string): string {
  if (!shortRef.includes('/')) {
    return shortRef
  }
  return remoteName ? shortRef.slice(remoteName.length + 1) : shortRef.split('/').slice(1).join('/')
}
