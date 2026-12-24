import {
  macosCredentialTargetForSlot,
  readAntigravityMacOSCredential,
  readAntigravityMacOSCredentialRevision,
  writeAntigravityMacOSCredential,
  type AntigravityKeychainRevision
} from './native-macos-credentials'
import {
  readAntigravityLinuxCredential,
  writeAntigravityLinuxCredential
} from './native-linux-credentials'
import type { AntigravityNativeCredential } from './native-credential-codec'
import type { AntigravityCredentialSlot } from './native-credential-slot'

export function hostKeyring(slot: AntigravityCredentialSlot): {
  read: () => Promise<AntigravityNativeCredential | null>
  write: (contents: string, beforeWrite?: () => void) => Promise<void>
  /** Only where reading the secret can raise a dialog: the Linux keyring refuses when locked. */
  revision?: () => Promise<AntigravityKeychainRevision | null>
} {
  if (process.platform === 'darwin') {
    const target = macosCredentialTargetForSlot(slot)
    return {
      read: () => readAntigravityMacOSCredential(target),
      write: (contents, beforeWrite) =>
        writeAntigravityMacOSCredential(contents, target, beforeWrite),
      revision: () => readAntigravityMacOSCredentialRevision(target)
    }
  }
  if (process.platform === 'linux') {
    return {
      read: () => readAntigravityLinuxCredential({ slot }),
      write: (contents, beforeWrite) => writeAntigravityLinuxCredential(contents, beforeWrite, slot)
    }
  }
  throw new Error('Native Antigravity account switching is not supported on this host.')
}
