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
  const { refreshDueLinearLogins } = await import('../linear/accounts/linear-login-refresh')
  if (!isActive()) {
    return
  }
  await refreshDueLinearLogins()
}
