import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const LINEAR_CREDENTIAL_FILES = ['linear-workspaces.json', 'linear-tokens', 'linear-token.enc']

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

/** Refreshes due Linear logins unless proven absent (ENOENT) or stopped/fenced. */
export async function refreshLinearLoginsIfPresent(isActive: () => boolean): Promise<void> {
  if (!isActive()) {
    return
  }
  const orcaDir = join(homedir(), '.orca')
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
  const [{ refreshDueLinearLogins }, { defaultHostOAuthRefreshDeps }] = await Promise.all([
    import('../linear/accounts/linear-login-refresh'),
    import('../host-oauth/host-oauth-refresh')
  ])
  if (!isActive()) {
    return
  }
  await refreshDueLinearLogins({
    now: defaultHostOAuthRefreshDeps.now,
    request: (url, init) => {
      // Recheck right before sending so stopping during async login reads never starts a rotating POST;
      // requests already in flight still complete and save their rotated refresh token.
      if (!isActive()) {
        return Promise.reject(new Error('linear login refresh cancelled'))
      }
      return defaultHostOAuthRefreshDeps.request(url, init)
    }
  })
}
