// QR public keys let paired clients derive application-layer ECDH encryption over plain WebSockets.
import { existsSync, linkSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { errorMessage } from '#shared/errors/error-message'
import { renameFileWithWindowsRetry } from '#shared/file-write/windows-retry-file-operations'
import {
  hardenExistingSecureFile,
  isUnreadableError,
  writeSecureJsonFile
} from '#shared/secure-storage/secure-file'
import {
  E2EE_KEYPAIR_FILENAME as KEYPAIR_FILENAME,
  MAX_E2EE_KEYPAIR_FILE_BYTES as MAX_KEYPAIR_FILE_BYTES
} from '#shared/remote-runtime/host-store/runtime-e2ee-keypair-file'

const KEYPAIR_VERSION = 1
const WHOLE_SECRET_RE = /"secretKeyB64"\s*:\s*"([A-Za-z0-9+/]{43}=)"/g

type KeypairFile = {
  v: number
  publicKeyB64: string
  secretKeyB64: string
}

export type E2EEKeypair = {
  publicKey: Uint8Array
  secretKey: Uint8Array
  publicKeyB64: string
}

// Advertise the key derived from the listener's secret, not a mismatched stored public key; leave the file intact.
function keypairFromSecret(secretKey: Uint8Array, storedPublicKey?: Uint8Array): E2EEKeypair {
  const { publicKey } = nacl.box.keyPair.fromSecretKey(secretKey)
  if (storedPublicKey && !Buffer.from(publicKey).equals(Buffer.from(storedPublicKey))) {
    console.warn(
      '[e2ee] stored public key does not match the secret key; advertising the derived key'
    )
  }
  return { publicKey, secretKey, publicKeyB64: Buffer.from(publicKey).toString('base64') }
}

/** Keeps the damaged file aside, and its key in use while the whole secret is still in the text. */
function replaceDamagedKeypair(userDataPath: string, text: string): E2EEKeypair {
  const filePath = join(userDataPath, KEYPAIR_FILENAME)
  const keptPath = `${filePath}.corrupt-${Date.now()}`
  const secrets = [...text.matchAll(WHOLE_SECRET_RE)]
  if (secrets.length === 1) {
    const keypair = keypairFromSecret(Uint8Array.from(Buffer.from(secrets[0][1], 'base64')))
    try {
      // A link keeps the file's protection and never leaves the live path empty.
      linkSync(filePath, keptPath)
      writeKeypair(userDataPath, keypair)
      console.warn(`[e2ee] Repaired the damaged pairing key file; the old file is at ${keptPath}`)
    } catch (error) {
      console.error('[e2ee] Could not repair the damaged pairing key file; using its key:', error)
    }
    return keypair
  }
  let kept = `The damaged file is at ${keptPath}`
  try {
    renameFileWithWindowsRetry(filePath, keptPath)
  } catch (error) {
    kept = `The damaged file could not be kept: ${errorMessage(error)}`
  }
  const keypair = writeNewE2EEKeypair(userDataPath)
  console.error(
    `[e2ee] The pairing key file was damaged, so Orca made a new key. Clients must pair with this host again. ${kept}`
  )
  return keypair
}

export function loadOrCreateE2EEKeypair(userDataPath: string): E2EEKeypair {
  const filePath = join(userDataPath, KEYPAIR_FILENAME)
  let text: string | null = null

  if (existsSync(filePath)) {
    try {
      hardenExistingSecureFile(filePath)
      // Bound synchronous startup reads; valid keypair files are tiny.
      if (statSync(filePath).size > MAX_KEYPAIR_FILE_BYTES) {
        text = ''
        throw new Error('E2EE keypair file is too large')
      }
      text = readFileSync(filePath, 'utf-8')
      const raw: KeypairFile = JSON.parse(text)
      if (raw.v === KEYPAIR_VERSION && raw.publicKeyB64 && raw.secretKeyB64) {
        const publicKey = Uint8Array.from(Buffer.from(raw.publicKeyB64, 'base64'))
        const secretKey = Uint8Array.from(Buffer.from(raw.secretKeyB64, 'base64'))
        if (publicKey.length === 32 && secretKey.length === 32) {
          return keypairFromSecret(secretKey, publicKey)
        }
      }
    } catch (error) {
      // Permission failure proves no corruption; regenerating would overwrite the only secret, unpair all devices and lose old-message decryption.
      if (isUnreadableError(error)) {
        throw new Error(
          `Cannot read the E2EE keypair at ${filePath}: the read failed. Refusing to regenerate it, which would invalidate every paired device.`,
          { cause: error }
        )
      }
      // Replace malformed files below. Never log this error: it can quote the secret.
    }
  }

  return text === null
    ? writeNewE2EEKeypair(userDataPath)
    : replaceDamagedKeypair(userDataPath, text)
}

/** Atomically replaces any stored keypair with a fresh one. */
export function writeNewE2EEKeypair(
  userDataPath: string,
  write?: (path: string, value: unknown) => boolean
): E2EEKeypair {
  const keypair = keypairFromSecret(nacl.box.keyPair().secretKey)
  writeKeypair(userDataPath, keypair, write)
  return keypair
}

function writeKeypair(
  userDataPath: string,
  { publicKeyB64, secretKey }: E2EEKeypair,
  write: (path: string, value: unknown) => boolean = (path, value) =>
    writeSecureJsonFile(path, value, { durable: 'compatible' })
): void {
  const secretKeyB64 = Buffer.from(secretKey).toString('base64')
  const data: KeypairFile = { v: KEYPAIR_VERSION, publicKeyB64, secretKeyB64 }
  write(join(userDataPath, KEYPAIR_FILENAME), data)
}
