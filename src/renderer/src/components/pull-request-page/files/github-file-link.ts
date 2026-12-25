import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

/** GitHub anchors each file of a pull request's Files page as diff-<sha256 hex of its path>. */
export async function openPullRequestFileOnGitHub(prUrl: string, path: string): Promise<void> {
  const filesUrl = `${prUrl.replace(/\/$/, '')}/files`
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(path))
    const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    openAppHttpLink(`${filesUrl}#diff-${hex.join('')}`)
  } catch {
    openAppHttpLink(filesUrl)
  }
}
