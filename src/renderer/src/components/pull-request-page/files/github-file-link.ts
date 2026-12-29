import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { bytesToHex } from '#shared/hashing/orca-hook-content-hash'
import { sha256 } from '#shared/hashing/sha256'

/** GitHub anchors each file of a pull request's Files page as diff-<sha256 hex of its path>. */
export function openPullRequestFileOnGitHub(prUrl: string, path: string): void {
  const digest = bytesToHex(sha256(new TextEncoder().encode(path)))
  openAppHttpLink(`${prUrl.replace(/\/$/, '')}/files#diff-${digest}`)
}
