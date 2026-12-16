import { readFile, stat } from 'node:fs/promises'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { GitHubRepositoryIdentity } from '../../shared/github/repositories/repository-identity'
import type { RepoKind } from '../../shared/repository/repo-types'
import { withoutByteOrderMark } from '../../shared/text/byte-order-mark'
import {
  faviconUrlFromWebsite,
  githubAvatarIcon,
  githubAvatarSlug,
  type RepoIcon
} from '../../shared/repository/appearance/repo-icon'
import { getRepoSlug } from '../github/client/fetch/repo-slug-upstream'
import {
  resolveFilesystemRouteForHost,
  resolveGitRouteForHost
} from '../providers/execution-host-provider-dispatch'
import { detectGitRemoteIdentity } from '../workspaces/catalog/repo-git-remote-identity'
import { detectLocalImageIcon } from './repo-icon-file-detection'
import { joinWorktreeRelativePath } from '../runtime/files/paths/runtime-relative-paths'

const WEBSITE_HOSTS_TO_SKIP = new Set([
  'github.com',
  'www.github.com',
  'gitlab.com',
  'www.gitlab.com',
  'bitbucket.org',
  'www.bitbucket.org'
])

function shouldUseWebsiteFavicon(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl.includes('://') ? rawUrl : `https://${rawUrl}`)
    return !WEBSITE_HOSTS_TO_SKIP.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

function packageHomepageIcon(packageJson: unknown): RepoIcon | null {
  if (!packageJson || typeof packageJson !== 'object') {
    return null
  }
  const homepage = (packageJson as { homepage?: unknown }).homepage
  if (typeof homepage !== 'string' || !shouldUseWebsiteFavicon(homepage)) {
    return null
  }
  const src = faviconUrlFromWebsite(homepage)
  return src ? { type: 'image', src, source: 'favicon', label: 'Website favicon' } : null
}

async function detectLocalPackageHomepageIcon(repoPath: string): Promise<RepoIcon | null> {
  try {
    const packageJsonPath = joinWorktreeRelativePath(repoPath, 'package.json')
    const info = await stat(packageJsonPath)
    if (!info.isFile() || info.size > 128 * 1024) {
      return null
    }
    return packageHomepageIcon(
      JSON.parse(withoutByteOrderMark(await readFile(packageJsonPath, 'utf8')))
    )
  } catch {
    return null
  }
}

// Runtime hosts must be refused: a null connection would read this machine's paths.
function repoRemoteReadConnection(
  executionHostId: ExecutionHostId
): { kind: 'refuse' } | { kind: 'dial'; connectionId: string | null } {
  const route = resolveGitRouteForHost(executionHostId)
  switch (route.kind) {
    case 'local':
      return { kind: 'dial', connectionId: null }
    case 'ssh':
      return { kind: 'dial', connectionId: route.connectionId }
    case 'runtime':
      return { kind: 'refuse' }
  }
}

export async function detectGitHubAvatarIcon(
  repoPath: string,
  executionHostId: ExecutionHostId,
  upstream?: GitHubRepositoryIdentity | null
): Promise<RepoIcon | null> {
  try {
    const target = repoRemoteReadConnection(executionHostId)
    if (target.kind === 'refuse') {
      return null
    }
    const slug = githubAvatarSlug(await getRepoSlug(repoPath, target.connectionId), upstream)
    return slug ? githubAvatarIcon(slug) : null
  } catch {
    return null
  }
}

async function detectRepoLocalIcon(repoPath: string, executionHostId: ExecutionHostId) {
  try {
    // Remote paths must never resolve to this machine's files.
    if (resolveFilesystemRouteForHost(executionHostId).kind === 'local') {
      const { icon, blocked } = await detectLocalImageIcon(repoPath)
      // A rejected file must not turn a local image into a third-party request.
      if (icon || blocked) {
        return { icon, blocked }
      }
      return { icon: await detectLocalPackageHomepageIcon(repoPath), blocked: false }
    }
  } catch {
    return { icon: null, blocked: true }
  }
  return { icon: null, blocked: false }
}

export async function detectRepoIcon({
  repoPath,
  kind,
  executionHostId,
  upstream
}: {
  repoPath: string
  kind: RepoKind
  executionHostId: ExecutionHostId
  upstream?: GitHubRepositoryIdentity | null
}): Promise<RepoIcon | undefined> {
  const { icon, blocked } = await detectRepoLocalIcon(repoPath, executionHostId)
  if (icon || blocked || kind !== 'git') {
    return icon ?? undefined
  }
  return (await detectGitHubAvatarIcon(repoPath, executionHostId, upstream)) ?? undefined
}

export async function detectRepoLocalMetadata({
  repoPath,
  kind,
  executionHostId
}: {
  repoPath: string
  kind: RepoKind
  executionHostId: ExecutionHostId
}) {
  const gitRemoteIdentity =
    kind === 'git'
      ? await detectGitRemoteIdentity(repoPath, executionHostId, { hostGit: true })
      : null
  const { icon: repoIcon } = await detectRepoLocalIcon(repoPath, executionHostId)
  return {
    ...(repoIcon ? { repoIcon } : {}),
    ...(gitRemoteIdentity ? { gitRemoteIdentity } : {})
  }
}
