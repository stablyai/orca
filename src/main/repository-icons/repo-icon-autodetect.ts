import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RepoKind } from '#shared/repository/repo-types'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { faviconUrlFromWebsite, type RepoIcon } from '#shared/repository/appearance/repo-icon'
import { resolveFilesystemRouteForHost } from '../providers/execution-host-provider-dispatch'
import { detectGitRemoteIdentity } from '../workspaces/catalog/repo-git-remote-identity'
import { detectRepoFileIcon, readLocalIconFile } from './repo-icon-file-detection'
import { readDeclaredRepoAppearance } from './repo-appearance-declaration'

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
    const bytes = await readLocalIconFile(repoPath, 'package.json', 128 * 1024)
    return bytes
      ? packageHomepageIcon(JSON.parse(withoutByteOrderMark(bytes.toString('utf8'))))
      : null
  } catch {
    return null
  }
}

async function detectRepoLocalIcon(
  repoPath: string,
  executionHostId: ExecutionHostId
): Promise<RepoIcon | undefined> {
  try {
    const route = resolveFilesystemRouteForHost(executionHostId)
    const fileIcon = await detectRepoFileIcon(repoPath, route)
    if (fileIcon) {
      return fileIcon
    }
    return (
      (route.kind === 'local' ? await detectLocalPackageHomepageIcon(repoPath) : null) ?? undefined
    )
  } catch {
    return undefined
  }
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
  const appearance = await (async () => {
    try {
      const route = resolveFilesystemRouteForHost(executionHostId)
      return route.kind === 'local' ? await readDeclaredRepoAppearance(repoPath) : {}
    } catch {
      return {}
    }
  })()
  const repoIcon = appearance.repoIcon ?? (await detectRepoLocalIcon(repoPath, executionHostId))
  return {
    ...appearance,
    ...(repoIcon ? { repoIcon } : {}),
    ...(gitRemoteIdentity ? { gitRemoteIdentity } : {})
  }
}
