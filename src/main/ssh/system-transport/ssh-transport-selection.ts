import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import {
  listDefaultIdentityFilePaths,
  resolveIdentityFilePaths
} from '../authentication/ssh-auth-resolution'
import { resolveSshConfigHomePath } from '../config/ssh-config-path-expansion'
import {
  findOpenSshPostQuantumKeyType,
  isOpenSshSecurityKeyPrivateKey,
  isOpenSshSecurityKeyPublicKey
} from '../authentication/ssh-security-key-identity'
import { createCancelledConnectAttemptError } from '../connection/reconnect/ssh-connect-attempt-cancellation'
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

async function identityRequiresSystemSsh(keyPath: string, signal?: AbortSignal): Promise<boolean> {
  const resolvedPath = resolveSshConfigHomePath(keyPath)
  const identity = (await readSshIdentityFile(resolvedPath)).contents
  signal?.throwIfAborted()
  // Why: a present private key wins; a `.pub` beside it may describe a key already replaced.
  if (identity !== null) {
    return isOpenSshSecurityKeyPublicKey(identity) || isOpenSshSecurityKeyPrivateKey(identity)
  }
  const publicIdentity = (await readSshIdentityFile(`${resolvedPath}.pub`)).contents
  return publicIdentity !== null && isOpenSshSecurityKeyPublicKey(publicIdentity)
}

function checkIdentityPair(
  first: string,
  second: string,
  release: () => void,
  signal?: AbortSignal
): Promise<boolean> {
  pairInFlight = true
  // The first settled read frees the normal slot. The other still occupies the extra slot.
  return new Promise((resolve, reject) => {
    let remaining = 2
    for (const path of [first, second]) {
      identityRequiresSystemSsh(path, signal)
        .then((matches) => {
          if (matches) {
            resolve(true)
          }
        }, reject)
        .finally(() => {
          remaining -= 1
          if (remaining === 1) {
            release()
          } else {
            pairInFlight = false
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

// Use ssh -G identity candidates, including built-in defaults; guess defaults only when config resolution failed.
function listCandidateIdentityPaths(
  target: SshTarget,
  resolved: Pick<SshResolvedConfig, 'identityFile'> | null
): string[] {
  const resolvedPaths = resolveIdentityFilePaths(target, resolved)
  return resolvedPaths.length === 0 && !resolved && !target.identityFile && !target.identityFileNone
    ? listDefaultIdentityFilePaths()
    : resolvedPaths
}

async function readIdentityInSlot(
  path: string,
  signal?: AbortSignal
): ReturnType<typeof readSshIdentityFile> {
  const release = await identitySlots.acquire(0, signal)
  try {
    signal?.throwIfAborted()
    return await readSshIdentityFile(path)
  } finally {
    release()
  }
}

// Only the first present identity counts: ssh2 throws on that one but skips later ones, and moving a working host would drop the host key Orca stored for it.
export async function findPostQuantumIdentityKeyType(
  target: SshTarget,
  resolved: Pick<SshResolvedConfig, 'identityFile'> | null,
  signal?: AbortSignal
): Promise<string | null> {
  let keyType: string | null = null
  try {
    for (const keyPath of listCandidateIdentityPaths(target, resolved)) {
      const path = resolveSshConfigHomePath(keyPath)
      const identity = await readIdentityInSlot(path, signal)
      if (identity.contents) {
        keyType = findOpenSshPostQuantumKeyType(identity.contents)
        break
      }
      // ssh2 skips an unreadable key too; only a `.pub` with no private file names a key held by the agent.
      if (keyType || identity.problem) {
        continue
      }
      const publicIdentity = (await readIdentityInSlot(`${path}.pub`, signal)).contents
      keyType = publicIdentity && findOpenSshPostQuantumKeyType(publicIdentity)
    }
    signal?.throwIfAborted()
  } catch (error) {
    if (signal?.aborted) {
      throw createCancelledConnectAttemptError()
    }
    throw error
  }
  return keyType
}

export async function requiresSystemSshForSecurityKey(
  target: SshTarget,
  resolved: Pick<SshResolvedConfig, 'identityFile'> | null,
  signal?: AbortSignal
): Promise<boolean> {
  const identityPaths = listCandidateIdentityPaths(target, resolved)
  try {
    for (let i = 0; i < identityPaths.length; i++) {
      const release = await identitySlots.acquire(0, signal)
      if (signal?.aborted) {
        release()
        throw signal.reason
      }
      // Check the preferred identity alone so a first match never starts a speculative read.
      const pair = i > 0 && i + 1 < identityPaths.length && !pairInFlight
      const matches = pair
        ? await checkIdentityPair(identityPaths[i], identityPaths[i + 1], release, signal)
        : await identityRequiresSystemSsh(identityPaths[i], signal).finally(release)
      signal?.throwIfAborted()
      if (matches) {
        return findSystemSsh() !== null
      }
      if (pair) {
        i++
      }
    }
    return false
  } catch (error) {
    if (signal?.aborted) {
      throw createCancelledConnectAttemptError()
    }
    throw error
  }
}
