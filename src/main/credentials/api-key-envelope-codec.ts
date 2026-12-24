import { stat } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import { isUnreadableError } from '../../shared/secure-storage/secure-file'
import { fileStatSignature } from '../filesystem/file-stat-signature'
import { ApiKeyFileUnreadableError } from './api-key-file-unreadable-error'

export type ApiKeyEnvelope = {
  kind: 'encrypted' | 'plaintext' | 'os-sealed'
  payload: Buffer
}

export type StatKeyFileResult = { exists: false } | { exists: true; signature: string | null }

/** Envelope codec plus signature stat for one provider's API-key file. */
export function createApiKeyEnvelopeCodec({
  envelopePrefix,
  providerLabel,
  logScope,
  onStatError
}: {
  envelopePrefix: string
  providerLabel: string
  logScope: string
  /** Drops any cached plaintext when a stat fails the way the store's cache expects. */
  onStatError: () => void
}) {
  function keyFileSignature(stats: BigIntStats): string | null {
    // Skip stat-only caching on filesystems without stable inodes (e.g. FAT32/synthetic mounts).
    if (stats.ino === 0n) {
      return null
    }
    return `${fileStatSignature(stats)}:${stats.birthtimeNs}`
  }

  async function statKeyFile(keyPath: string): Promise<StatKeyFileResult> {
    try {
      const stats = await stat(keyPath, { bigint: true })
      return { exists: true, signature: keyFileSignature(stats) }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { exists: false }
      }
      onStatError()
      if (isUnreadableError(error)) {
        console.warn(`[${logScope}] failed to read API key file`, error)
        throw new ApiKeyFileUnreadableError(`${providerLabel} API key file could not be read`)
      }
      throw error
    }
  }

  function encode(kind: ApiKeyEnvelope['kind'], payload: Buffer): string {
    return `${envelopePrefix}${kind}:${payload.toString('base64')}`
  }

  function decode(raw: Buffer): ApiKeyEnvelope {
    const text = raw.toString('utf8')
    if (!text.startsWith(envelopePrefix)) {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    const rest = text.slice(envelopePrefix.length)
    const separator = rest.indexOf(':')
    if (separator === -1) {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    const kind = rest.slice(0, separator)
    if (kind !== 'encrypted' && kind !== 'plaintext' && kind !== 'os-sealed') {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    return {
      kind,
      payload: Buffer.from(rest.slice(separator + 1), 'base64')
    }
  }

  function parseOrNull(raw: Buffer): ApiKeyEnvelope | null {
    try {
      return decode(raw)
    } catch {
      return null
    }
  }

  function readEnvelope(envelope: ApiKeyEnvelope): string {
    if (envelope.kind === 'plaintext') {
      return envelope.payload.toString('utf8')
    }
    if (!getSecretStore().isEncryptionAvailable()) {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    return getSecretStore().decryptString(envelope.payload)
  }

  return { encode, decode, parseOrNull, readEnvelope, statKeyFile }
}
