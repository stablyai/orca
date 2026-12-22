import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { join } from 'node:path'
import {
  macosCredentialTargetForSlot,
  readAntigravityMacOSCredential,
  readAntigravityMacOSCredentialPresence,
  readAntigravityMacOSCredentialRevision,
  writeAntigravityMacOSCredential,
  type AntigravityKeychainRevision
} from './native-macos-credentials'
import {
  readAntigravityLinuxCredential,
  writeAntigravityLinuxCredential
} from './native-linux-credentials'
import type { AntigravityCredentialBackend } from './native-account-service'
import type { AntigravityNativeCredential } from './native-credential-codec'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import {
  createAntigravityWindowsCredentialBackend,
  getAntigravityWindowsHome
} from './native-windows-credentials'
import {
  readAntigravityCredentialFile,
  createAntigravityFileCredentialBackend,
  isAntigravityContainerOrWslHost,
  isAntigravityFileStorageHost
} from './native-file-credentials'
import { markPublishedError } from './native-file-credential-stage'
import {
  antigravityTokenFileForSlot,
  antigravityUnifiedSessionFlagPath,
  chooseAntigravitySlotMedium,
  fileSlotMedium,
  resolveActiveAntigravitySlot,
  writeSlottedAntigravityCredential,
  type AntigravityCredentialSlot,
  type AntigravitySlotMedium
} from './native-credential-slot'
import {
  antigravityKeyringFallbackMarker,
  probeFilePresence,
  readAntigravityKeyringFallback,
  readHostCredentialWithFallback,
  resolveHostWriteSlotAccess
} from './native-linux-file-fallback'
export {
  KEYRING_FALLBACK_FUTURE_SKEW_MS,
  KEYRING_FALLBACK_MS,
  antigravityKeyringFallbackMarker,
  isKeyringFallbackActiveAt,
  readAntigravityKeyringFallback
} from './native-linux-file-fallback'
export {
  createAntigravityFileCredentialBackend,
  isAntigravityFileStorageHost
} from './native-file-credentials'

const markerPresent = async (path: string): Promise<boolean> =>
  (await probeFilePresence(path)) !== 'absent'

const CONFLICT =
  'The native Antigravity credential changed during selection; refresh before retrying.'

function hostKeyring(slot: AntigravityCredentialSlot): {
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

export function createAntigravityHostCredentialBackend(home: string): AntigravityCredentialBackend {
  if (process.platform === 'win32') {
    return createAntigravityWindowsCredentialBackend(getAntigravityWindowsHome(process.env))
  }
  const root = join(home, '.gemini', 'antigravity-cli')
  const fileFor = (slot: AntigravityCredentialSlot) => {
    const path = join(root, antigravityTokenFileForSlot(slot))
    const file = createAntigravityFileCredentialBackend(path)
    const read = async () => {
      const raw = await readAntigravityCredentialFile(path)
      return raw === null ? null : parseAntigravityNativeCredential(raw)
    }
    return agyProfileRoutingEnabled() ? { ...file, read } : file
  }
  const files = { legacy: fileFor('legacy'), unified: fileFor('unified') }
  const location = {
    userHome: home,
    appDataDir: root,
    keyringBypassed:
      isAntigravityFileStorageHost(process.env) ||
      (process.platform === 'linux' && isAntigravityContainerOrWslHost())
  }
  const activeSlot = () => resolveActiveAntigravitySlot(location)
  async function readableSlot(resolveSlot = activeSlot) {
    const slot = await resolveSlot()
    if (slot === 'unreadable') {
      throw new Error('Orca cannot tell which Antigravity login agy uses; refresh before retrying.')
    }
    return slot
  }
  const slotted = {
    env: process.env,
    flagPath: antigravityUnifiedSessionFlagPath(location),
    activeSlot
  }
  if (location.keyringBypassed) {
    const readActive = async () => files[await readableSlot()].read()
    return {
      automaticSelection: async () => true,
      read: readActive,
      write: (contents, expected, beforeWrite) => {
        let sourceSlot: AntigravityCredentialSlot | undefined
        const verifySource = async () => {
          if (sourceSlot && ((await files[sourceSlot].read())?.contents ?? null) !== expected) {
            throw new Error(CONFLICT)
          }
        }
        return writeSlottedAntigravityCredential({
          ...slotted,
          contents,
          expected,
          beforeWrite,
          readActive,
          writeSameSlot: (slot, next, current, publish) =>
            files[slot].write(next, current, publish),
          prepareCrossSlot: async (source) => {
            sourceSlot = source
          },
          targetMedium: async (target) => fileSlotMedium(files[target]),
          verifyBeforeFlip: verifySource,
          verifyAfterFlip: verifySource
        })
      }
    }
  }
  const keyrings = { legacy: hostKeyring('legacy'), unified: hostKeyring('unified') }
  const marker = antigravityKeyringFallbackMarker(home)
  const fileStoreOnly = async () => (await readAntigravityKeyringFallback(home)) === 'active'
  const readStoredSlot = async (slot: AntigravityCredentialSlot, fileOnly = false) =>
    (fileOnly || (await fileStoreOnly()) ? null : await keyrings[slot].read()) ?? files[slot].read()
  const readActiveCredential = async (allowMissingSecretTool: boolean) => {
    const slot = await readableSlot()
    return readHostCredentialWithFallback({
      location,
      slot,
      fileStoreOnly,
      readKeyring: () => keyrings[slot].read(),
      readFallbackFile: () => files[slot].read(),
      env: process.env,
      allowMissingSecretTool
    })
  }
  // The macOS keychain answers whether an item exists from its attributes, without a dialog.
  const inKeyring = async (slot: AntigravityCredentialSlot) =>
    (await (keyrings[slot].revision ?? keyrings[slot].read)()) !== null
  async function writeSameSlot(
    slot: AntigravityCredentialSlot,
    contents: string,
    expected: string | null,
    beforeWrite?: () => void,
    fallbackFileMedium = false
  ) {
    if (((await readActiveCredential(false))?.contents ?? null) !== expected) {
      throw new Error(CONFLICT)
    }
    const native = fallbackFileMedium ? null : await keyrings[slot].read()
    if (await markerPresent(marker)) {
      throw new Error(CONFLICT)
    }
    if (native) {
      if (native.contents !== expected) {
        throw new Error(CONFLICT)
      }
      await keyrings[slot].write(contents, beforeWrite)
    } else {
      await files[slot].write(contents, expected, beforeWrite)
    }
    try {
      if ((await readActiveCredential(false))?.contents !== contents) {
        throw new Error(CONFLICT)
      }
    } catch (error) {
      throw markPublishedError(error)
    }
  }
  return {
    automaticSelection: async () => {
      if (process.platform !== 'darwin') {
        return true
      }
      const slot = await activeSlot()
      if (slot === 'unreadable') {
        return false
      }
      const presence = await readAntigravityMacOSCredentialPresence(
        macosCredentialTargetForSlot(slot)
      )
      if (presence !== 'absent') {
        return presence === 'timeout' ? presence : presence !== 'locked'
      }
      // A cross-slot switch from a file-backed slot still writes into an existing keychain item.
      const other: AntigravityCredentialSlot = slot === 'unified' ? 'legacy' : 'unified'
      const otherPresence = await readAntigravityMacOSCredentialPresence(
        macosCredentialTargetForSlot(other)
      )
      return otherPresence === 'timeout' ? otherPresence : otherPresence !== 'locked'
    },
    read: () => readActiveCredential(true),
    ...(process.platform === 'darwin'
      ? {
          async readWithoutPrompt() {
            const slot = await readableSlot()
            const revision = keyrings[slot].revision
            const item = (await fileStoreOnly()) || !revision ? null : await revision()
            // With no keychain item agy uses its token file, which reads without a prompt.
            return item ?? { credential: await files[slot].read() }
          }
        }
      : {}),
    async write(contents, expected, beforeWrite) {
      // agy returns to the keyring once the marker expires, so a switch saved now may not hold.
      if (await markerPresent(marker)) {
        throw new Error(
          'Antigravity has a keyring fallback marker; Orca cannot verify which credential store agy will use.'
        )
      }
      const writeAccess = await resolveHostWriteSlotAccess(location, slotted, keyrings.legacy.read)
      let sourceFingerprint: string | null | undefined
      let sourceSettled = false
      let sourceSlot: AntigravityCredentialSlot | undefined
      const verifySource = async () => {
        if (await markerPresent(marker)) {
          throw new Error(CONFLICT)
        }
        if (!sourceSlot) {
          return
        }
        const revision = keyrings[sourceSlot].revision
        if (revision && sourceSettled) {
          const currentFingerprint = (await revision())?.fingerprint ?? null
          if (currentFingerprint !== sourceFingerprint) {
            throw new Error(CONFLICT)
          }
          if (
            currentFingerprint === null &&
            ((await files[sourceSlot].read())?.contents ?? null) !== expected
          ) {
            throw new Error(CONFLICT)
          }
        } else if (
          ((await readStoredSlot(sourceSlot, writeAccess.fallbackFileMedium))?.contents ?? null) !==
          expected
        ) {
          throw new Error(CONFLICT)
        }
      }
      await writeSlottedAntigravityCredential({
        ...slotted,
        ...writeAccess,
        contents,
        expected,
        beforeWrite,
        readActive: () => readActiveCredential(false),
        writeSameSlot: (slot, next, current, publish) =>
          writeSameSlot(slot, next, current, publish, writeAccess.fallbackFileMedium),
        prepareCrossSlot: async (source) => {
          sourceSlot = source
          const readRev = keyrings[source].revision
          if (!readRev) {
            return
          }
          // Capture a settled baseline before `readActive()` validates `expected`, waiting out the
          // current `mdat` second so a same-second rewrite cannot keep an equal fingerprint.
          let rev = await readRev()
          const wait = rev && !rev.settled ? rev.stableFrom - Date.now() : 0
          if (wait > 0 && wait <= 1000) {
            await new Promise((resolve) => setTimeout(resolve, wait))
            rev = await readRev()
          }
          sourceFingerprint = rev?.fingerprint ?? null
          sourceSettled = rev ? rev.settled : true
        },
        targetMedium: async (target, source) =>
          chooseAntigravitySlotMedium<AntigravitySlotMedium>({
            sourceInKeyring: async () =>
              !writeAccess.fallbackFileMedium &&
              (sourceFingerprint !== undefined
                ? sourceFingerprint !== null
                : await inKeyring(source)),
            targetInKeyring: () => inKeyring(target),
            // No compare-and-write in these keyrings, and reading the secret could prompt on macOS.
            keyring: { write: (next) => keyrings[target].write(next) },
            file: fileSlotMedium(
              files[target],
              target === 'unified' && writeAccess.guardUnifiedFile
            )
          }),
        verifyBeforeFlip: verifySource,
        verifyAfterFlip: verifySource
      })
    }
  }
}
