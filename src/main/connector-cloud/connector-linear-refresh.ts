import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { orcaUserDir } from '../credentials/orca-user-directory'

const LINEAR_CREDENTIAL_FILES = ['linear-workspaces.json', 'linear-tokens', 'linear-token.enc']

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

/** Refreshes due Linear logins unless proven absent (ENOENT) or stopped/fenced. */
export async function refreshLinearLoginsIfPresent(isActive: () => boolean): Promise<void> {
  if (!isActive()) {
    return
  }
  const orcaDir = orcaUserDir()
  const probes = await Promise.all(
    LINEAR_CREDENTIAL_FILES.map((name) =>
      access(join(orcaDir, name)).then(
        () => true,
        (error: unknown) => !isEnoentError(error)
      )
    )
  )
  if (!isActive() || !probes.some(Boolean)) {
    return
  }
  const [{ refreshDueLinearLogins }, { defaultHostOAuthRefreshDeps }, { mainSessionFetch }] =
    await Promise.all([
      import('../linear/accounts/linear-login-refresh'),
      import('../host-oauth/host-oauth-refresh'),
      import('../network/main-session-fetch')
    ])
  if (!isActive()) {
    return
  }
  const guardBeforeSend = (): void => {
    // Recheck right before network dispatch (including after async Electron proxy-readiness waits);
    // requests already dispatched still complete and save their rotated refresh token.
    if (!isActive()) {
      throw new Error('linear login refresh cancelled')
    }
  }
  await refreshDueLinearLogins({
    now: defaultHostOAuthRefreshDeps.now,
    request: (url, init) => {
      guardBeforeSend()
      return mainSessionFetch(url, { ...init, beforeSend: guardBeforeSend })
    }
  })
}
