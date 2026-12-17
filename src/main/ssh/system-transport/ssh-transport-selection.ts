import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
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

// Across connections and loopback checks, leave a default libuv worker for unrelated I/O.
const identitySlots = new PrioritySemaphore(2)
let pairInFlight = false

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

function checkIdentityPair(first: string, second: string, release: () => void): Promise<boolean> {
  pairInFlight = true
  // Return on a match, but keep the slot and the single extra read reserved until both settle.
  return new Promise((resolve, reject) => {
    let remaining = 2
    for (const path of [first, second]) {
      identityRequiresSystemSsh(path)
        .then((matches) => {
          if (matches) {
            resolve(true)
          }
        }, reject)
        .finally(() => {
          remaining -= 1
          if (remaining === 0) {
            pairInFlight = false
            release()
            resolve(false)
          }
        })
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
  for (let i = 0; i < identityPaths.length; i++) {
    const release = await identitySlots.acquire(0)
    // Check the preferred identity alone so a first match never starts a speculative read.
    const pair = i > 0 && i + 1 < identityPaths.length && !pairInFlight
    const matches = pair
      ? await checkIdentityPair(identityPaths[i], identityPaths[i + 1], release)
      : await identityRequiresSystemSsh(identityPaths[i]).finally(release)
    if (matches) {
      return findSystemSsh() !== null
    }
    if (pair) {
      i++
    }
  }
  return false
}
