import { getGiteaAuthStatus } from '../gitea/client'
import type { PreflightStatus } from './preflight-status'

export type LocalPreflightCache = {
  result: PreflightStatus
  expiresAt: number
  giteaReread?: Promise<PreflightStatus>
}

/** Re-reads only Gitea, so an answer given before the login shell's does not probe the CLIs again. */
export function rereadGitea(cached: LocalPreflightCache): Promise<PreflightStatus> {
  cached.giteaReread ??= getGiteaAuthStatus()
    .then((gitea) => (cached.result = { ...cached.result, gitea }))
    .finally(() => {
      cached.giteaReread = undefined
    })
  return cached.giteaReread
}
