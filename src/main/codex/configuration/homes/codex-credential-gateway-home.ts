import { posix, win32 } from 'node:path'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'

/** Folder of a paired worker's Codex home whose model calls go to its coordinator's credential gateway. */
export const CREDENTIAL_GATEWAY_CODEX_DIR = 'codex-credential-gateway'

// Worker threads have no AppEnvironment, so their spawner hands them main's userData.
let workerUserDataPath: string | null = null

export function adoptCredentialGatewayUserDataPath(userDataPath: string): void {
  workerUserDataPath = userDataPath
}

/**
 * `<userData>/worker-account-grants/peers/<peer>/codex-credential-gateway/home`: its config.toml is
 * the gateway's own (worker-account-grant-store), never a mirror of this host's ~/.codex.
 */
export function isCredentialGatewayCodexHome(
  homePath: string,
  userDataPath: string | null = hasAppEnvironment()
    ? getAppEnvironment().getPath('userData')
    : workerUserDataPath,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!userDataPath) {
    return false
  }
  const path = platform === 'win32' ? win32 : posix
  // Windows paths are case-insensitive, so a differently cased home is still the same folder.
  const fold = (p: string): string => (platform === 'win32' ? p.toLowerCase() : p)
  const peersRoot = fold(path.resolve(userDataPath, 'worker-account-grants', 'peers'))
  const rel = path.relative(peersRoot, fold(path.resolve(homePath)))
  if (!rel || path.isAbsolute(rel)) {
    return false
  }
  const parts = rel.split(path.sep)
  return (
    parts.length === 3 &&
    parts[0] !== '..' &&
    parts[1] === CREDENTIAL_GATEWAY_CODEX_DIR &&
    parts[2] === 'home'
  )
}
