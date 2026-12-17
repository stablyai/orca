// QR public keys let paired clients derive application-layer ECDH encryption over plain WebSockets.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { readNodeFileWithinLimit } from '../../../../../shared/file-content/node-bounded-file-reader'
import {
  hardenExistingSecureFile,
  isUnreadableError,
  writeSecureJsonFile
} from '../../../../../shared/secure-storage/secure-file'
import {
  E2EE_KEYPAIR_FILENAME as KEYPAIR_FILENAME,
  MAX_E2EE_KEYPAIR_FILE_BYTES as MAX_KEYPAIR_FILE_BYTES
} from '../../../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'

const KEYPAIR_VERSION = 1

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

export type StoredE2EEKeypair = E2EEKeypair & {
  matchesStoredFields(file: KeypairFile): boolean
}

// Legacy files may store a stale public key. Only the derived key is advertised.
function storedKeypair(
  keys: nacl.BoxKeyPair,
  { publicKeyB64, secretKeyB64 }: KeypairFile
): StoredE2EEKeypair {
  return {
    ...keys,
    publicKeyB64: Buffer.from(keys.publicKey).toString('base64'),
    matchesStoredFields: (file) =>
      file.v === KEYPAIR_VERSION &&
      file.publicKeyB64 === publicKeyB64 &&
      file.secretKeyB64 === secretKeyB64
  }
}

export function loadOrCreateE2EEKeypair(userDataPath: string): StoredE2EEKeypair {
  const filePath = join(userDataPath, KEYPAIR_FILENAME)

  if (existsSync(filePath)) {
    try {
      hardenExistingSecureFile(filePath)
      // Bound synchronous startup reads; valid keypair files are tiny.
      if (statSync(filePath).size > MAX_KEYPAIR_FILE_BYTES) {
        throw new Error('E2EE keypair file is too large')
      }
      const raw: KeypairFile = JSON.parse(readFileSync(filePath, 'utf-8'))
      if (raw.v === KEYPAIR_VERSION && raw.publicKeyB64 && raw.secretKeyB64) {
        const publicKey = Buffer.from(raw.publicKeyB64, 'base64')
        const secretKey = Uint8Array.from(Buffer.from(raw.secretKeyB64, 'base64'))
        if (publicKey.length === 32 && secretKey.length === 32) {
          const keys = nacl.box.keyPair.fromSecretKey(secretKey)
          if (!publicKey.equals(keys.publicKey)) {
            console.warn(
              '[e2ee] stored public key does not match the secret key; advertising the derived key'
            )
          }
          return storedKeypair(keys, raw)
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
      // Replace malformed files below.
    }
  }

  return writeNewE2EEKeypair(userDataPath)
}

// A delayed listener must never regenerate or adopt another host's credentials.
export async function matchesStoredE2EEKeypair(
  userDataPath: string,
  keypair: StoredE2EEKeypair
): Promise<boolean> {
  try {
    const { buffer } = await readNodeFileWithinLimit(
      join(userDataPath, KEYPAIR_FILENAME),
      MAX_KEYPAIR_FILE_BYTES,
      { regularFileOnly: true }
    )
    return keypair.matchesStoredFields(JSON.parse(buffer.toString('utf8')))
  } catch {
    return false
  }
}

/** Atomically replaces any stored keypair with a fresh one. */
export function writeNewE2EEKeypair(
  userDataPath: string,
  write: (path: string, value: unknown) => boolean = (path, value) =>
    writeSecureJsonFile(path, value, { durable: 'compatible' })
): StoredE2EEKeypair {
  const keypair = nacl.box.keyPair()
  const publicKeyB64 = Buffer.from(keypair.publicKey).toString('base64')
  const secretKeyB64 = Buffer.from(keypair.secretKey).toString('base64')

  const data: KeypairFile = { v: KEYPAIR_VERSION, publicKeyB64, secretKeyB64 }
  write(join(userDataPath, KEYPAIR_FILENAME), data)

  return storedKeypair(keypair, data)
}
