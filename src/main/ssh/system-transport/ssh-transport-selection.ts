import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import {
  listDefaultIdentityFilePaths,
  resolveIdentityFilePaths
} from '../authentication/ssh-auth-resolution'
import { resolveSshConfigHomePath } from '../config/ssh-config-path-expansion'
import {
  isOpenSshSecurityKeyPrivateKey,
  isOpenSshSecurityKeyPublicKey
} from '../authentication/ssh-security-key-identity'
import { readSshIdentityFile } from '../authentication/ssh-identity-file-read'
import { isOpenSshConfigBackedTarget } from './system-ssh-args'
import { findSystemSsh } from './system-ssh-binary'

type TransportResolvedConfig = Pick<
  SshResolvedConfig,
  'proxyUseFdpass' | 'proxyCommand' | 'proxyJump'
>

const IDENTITY_BATCH_SIZE = 4

async function identityRequiresSystemSsh(keyPath: string): Promise<boolean> {
  const resolvedPath = resolveSshConfigHomePath(keyPath)
  const identity = (await readSshIdentityFile(resolvedPath)).contents
  // Why: a present private key wins; a `.pub` beside it may describe a key already replaced.
  if (identity !== null) {
    return isOpenSshSecurityKeyPublicKey(identity) || isOpenSshSecurityKeyPrivateKey(identity)
  }
  const publicIdentity = (await readSshIdentityFile(`${resolvedPath}.pub`)).contents
  return publicIdentity !== null && isOpenSshSecurityKeyPublicKey(publicIdentity)
}

function batchRequiresSystemSsh(paths: string[]): Promise<boolean> {
  if (paths.length === 0) {
    return Promise.resolve(false)
  }
  // A slow unrelated identity must not delay a match. Only a negative result needs every read.
  return new Promise((resolve, reject) => {
    let remaining = paths.length
    for (const path of paths) {
      identityRequiresSystemSsh(path).then((matches) => {
        remaining -= 1
        if (matches || remaining === 0) {
          resolve(matches)
        }
      }, reject)
    }
  })
}

export function shouldUseSystemSshTransport(
  target: SshTarget,
  resolved: TransportResolvedConfig | null
): boolean {
  if (isOpenSshConfigBackedTarget(target) && resolved) {
    return (
      process.env.ORCA_SSH_FORCE_SYSTEM_TRANSPORT === '1' ||
      resolved.proxyUseFdpass === true ||
      resolved.proxyCommand != null ||
      resolved.proxyJump != null
    )
  }
  return (
    process.env.ORCA_SSH_FORCE_SYSTEM_TRANSPORT === '1' ||
    target.proxyCommand != null ||
    target.jumpHost != null ||
    resolved?.proxyUseFdpass === true ||
    resolved?.proxyCommand != null ||
    resolved?.proxyJump != null
  )
}

export async function requiresSystemSshForSecurityKey(
  target: SshTarget,
  resolved: Pick<SshResolvedConfig, 'identityFile'> | null
): Promise<boolean> {
  const resolvedPaths = resolveIdentityFilePaths(target, resolved)
  // Use ssh -G identity candidates, including built-in defaults; guess defaults only when config resolution failed.
  const identityPaths =
    resolvedPaths.length === 0 && !resolved && !target.identityFile && !target.identityFileNone
      ? listDefaultIdentityFilePaths()
      : resolvedPaths
  // Bound concurrent reads while overlapping filesystem latency on network homes.
  for (let i = 0; i < identityPaths.length; i += IDENTITY_BATCH_SIZE) {
    const batch = identityPaths.slice(i, i + IDENTITY_BATCH_SIZE)
    if (await batchRequiresSystemSsh(batch)) {
      // Inspect all keys, but without system ssh leave agent/password auth available through ssh2.
      return findSystemSsh() !== null
    }
  }
  return false
}
