import {
  credentialFileExists,
  hardenCredentialFile,
  inCredentialFileOrder
} from '../credentials/credential-file-io'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { readFile } from 'node:fs/promises'
import { orcaUserDir } from '../credentials/orca-user-directory'
import { join } from 'node:path'
import type { SecretAtRestProtection } from '../../shared/secure-storage/secret-at-rest-protection'

const ZCODE_PLAN_API_KEY_FILE = 'zcode-plan-api-key.enc'
export const API_KEY_ENVELOPE_PREFIX = 'orca-zcode-plan-api-key:v1:'

export type ZcodePlanApiKeyEnvelope = {
  kind: 'encrypted' | 'plaintext'
  payload: Buffer
}

export function getZcodePlanApiKeyPath(): string {
  return join(orcaUserDir(), ZCODE_PLAN_API_KEY_FILE)
}

export function encodeZcodePlanApiKeyEnvelope(
  kind: ZcodePlanApiKeyEnvelope['kind'],
  payload: Buffer
): string {
  return `${API_KEY_ENVELOPE_PREFIX}${kind}:${payload.toString('base64')}`
}

export function decodeZcodePlanApiKeyEnvelope(raw: Buffer): ZcodePlanApiKeyEnvelope {
  const text = raw.toString('utf8')
  if (!text.startsWith(API_KEY_ENVELOPE_PREFIX)) {
    throw new Error('GLM Coding Plan API key could not be decrypted')
  }
  const rest = text.slice(API_KEY_ENVELOPE_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator === -1) {
    throw new Error('GLM Coding Plan API key could not be decrypted')
  }
  const kind = rest.slice(0, separator)
  if (kind !== 'encrypted' && kind !== 'plaintext') {
    throw new Error('GLM Coding Plan API key could not be decrypted')
  }
  return {
    kind,
    payload: Buffer.from(rest.slice(separator + 1), 'base64')
  }
}

export function readZcodePlanApiKeyDecodedEnvelope(envelope: ZcodePlanApiKeyEnvelope): string {
  if (envelope.kind === 'plaintext') {
    return envelope.payload.toString('utf8')
  }
  if (!getSecretStore().isEncryptionAvailable()) {
    throw new Error('GLM Coding Plan API key could not be decrypted')
  }
  return getSecretStore().decryptString(envelope.payload)
}

/** Seal one key in the legacy envelope format so plan-list entries share it. */
export function sealZcodePlanApiKey(key: string): { envelope: string; plaintext: boolean } {
  if (getSecretStore().isEncryptionAvailable()) {
    return {
      envelope: encodeZcodePlanApiKeyEnvelope('encrypted', getSecretStore().encryptString(key)),
      plaintext: false
    }
  }
  return {
    envelope: encodeZcodePlanApiKeyEnvelope('plaintext', Buffer.from(key, 'utf8')),
    plaintext: true
  }
}

export function openZcodePlanApiKeyEnvelope(envelope: string): string {
  return readZcodePlanApiKeyDecodedEnvelope(
    decodeZcodePlanApiKeyEnvelope(Buffer.from(envelope, 'utf8'))
  )
}

export function zcodePlanApiKeyEnvelopeProtection(envelope: string): SecretAtRestProtection | null {
  try {
    return decodeZcodePlanApiKeyEnvelope(Buffer.from(envelope, 'utf8')).kind === 'plaintext'
      ? 'plaintext'
      : 'sealed'
  } catch {
    return null
  }
}

/** Raw legacy envelope bytes; migration copies them verbatim so no decrypt is needed. */
export async function readLegacyZcodePlanApiKeyEnvelope(): Promise<string | null> {
  return inCredentialFileOrder(`${getZcodePlanApiKeyPath()}.mutation`, async () => {
    const keyPath = getZcodePlanApiKeyPath()
    if (!(await credentialFileExists(keyPath))) {
      return null
    }
    try {
      await hardenCredentialFile(keyPath)
    } catch (error) {
      console.warn('[zcode] Failed to harden legacy GLM Coding Plan API key file', error)
    }
    return (await readFile(keyPath, 'utf8')).trim() || null
  })
}
