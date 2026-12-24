import {
  isRemoteAccessDisabledByPolicy,
  REMOTE_ACCESS_DISABLED_CODE,
  REMOTE_ACCESS_DISABLED_MESSAGE,
  setRemoteAccessDisabledByPolicy
} from '../../../shared/remote-runtime/remote-access-policy'
import { ORCAD_DESKTOP_REMOTE_ACCESS_DISABLED_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { RuntimeClientError } from '../connection/types'

let read: Promise<void> | null = null

/** Reads this machine's policy once, before the CLI dials or saves a server; local commands never need it. */
export function applyRemoteAccessPolicy(): Promise<void> {
  read ??= readPolicy()
  return read
}

async function readPolicy(): Promise<void> {
  const [{ loadManagedPolicy }, { managedPolicyDisablesRemoteAccess }] = await Promise.all([
    import('../../../main/orca-profiles/managed-policy/managed-policy-reader.js'),
    import('../../../shared/orca-profiles/orca-managed-policy.js')
  ])
  const { ORCA_MANAGED_POLICY_JSON, ORCA_MANAGED_POLICY_FILE } = process.env
  // The CLI can't tell a packaged build, so the development override may only add the restriction.
  const disabled =
    process.env[ORCAD_DESKTOP_REMOTE_ACCESS_DISABLED_ENV] === '1' ||
    managedPolicyDisablesRemoteAccess(await loadManagedPolicy({ packaged: true })) ||
    (Boolean(ORCA_MANAGED_POLICY_JSON || ORCA_MANAGED_POLICY_FILE) &&
      managedPolicyDisablesRemoteAccess(await loadManagedPolicy()))
  setRemoteAccessDisabledByPolicy(disabled)
}

export async function assertRemoteAccessAllowed(): Promise<void> {
  await applyRemoteAccessPolicy()
  if (isRemoteAccessDisabledByPolicy()) {
    throw new RuntimeClientError(REMOTE_ACCESS_DISABLED_CODE, REMOTE_ACCESS_DISABLED_MESSAGE)
  }
}
