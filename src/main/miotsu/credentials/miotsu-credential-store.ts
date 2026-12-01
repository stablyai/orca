import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { inCredentialFileOrder, stageCredentialFile } from '../../credentials/credential-file-io'
import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '../../../shared/secure-storage/secret-store'
import { miotsuCredentialFileId } from '../../../shared/miotsu/miotsu-credential-key'
import type {
  MiotsuCredentialErrorCode,
  MiotsuCredentialKey,
  MiotsuCredentialProtection,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import { parseStoredMiotsuConnections } from './miotsu-connection-records'

const CONNECTIONS_FILE = 'connections.json'
const CREDENTIALS_DIRECTORY = 'credentials'

export class MiotsuCredentialStoreError extends Error {
  constructor(
    readonly code: MiotsuCredentialErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'MiotsuCredentialStoreError'
  }
}

export type MiotsuCredentialStoreOptions = {
  /** Kairo's user-wide application home; the store owns a `miotsu` child. */
  baseDirectory: string
  secretStore?: () => SecretStore | null
}

/**
 * The token lives only as OS-keychain-sealed bytes in one file per
 * `(installation.id, API origin, account)`. Connection metadata carries no secret.
 */
export class MiotsuCredentialStore {
  private readonly baseDirectory: string
  private readonly secretStore: () => SecretStore | null

  constructor(options: MiotsuCredentialStoreOptions) {
    this.baseDirectory = options.baseDirectory
    this.secretStore = options.secretStore ?? defaultSecretStore
  }

  protection(): MiotsuCredentialProtection {
    const refusal = this.storageRefusal()
    return refusal === null ? { kind: 'os-keychain' } : { kind: 'unavailable', reason: refusal }
  }

  storageRefusal(): string | null {
    const store = this.secretStore()
    if (store === null) {
      return 'this host has no credential store.'
    }
    const sealing = store.describeSealing?.()
    if (sealing?.kind === 'none') {
      return sealing.reason
    }
    if (sealing?.kind === 'host-key') {
      return 'this host seals secrets with a local key, not the OS keychain.'
    }
    if (!store.isEncryptionAvailable()) {
      return 'the OS keychain is unavailable on this host.'
    }
    return sealing === undefined ? 'this host cannot report keychain sealing.' : null
  }

  async listConnections(): Promise<MiotsuStoredConnection[]> {
    return this.readConnections()
  }

  async getConnection(key: MiotsuCredentialKey): Promise<MiotsuStoredConnection | null> {
    const connections = await this.readConnections()
    return (
      connections.find(
        (connection) =>
          connection.installationId === key.installationId &&
          connection.apiOrigin === key.apiOrigin &&
          connection.account === key.account
      ) ?? null
    )
  }

  async saveConnection(connection: MiotsuStoredConnection): Promise<void> {
    await this.mutateConnections((connections) => {
      const next = connections.filter(
        (entry) =>
          !(
            entry.installationId === connection.installationId &&
            entry.apiOrigin === connection.apiOrigin &&
            entry.account === connection.account
          )
      )
      next.push(connection)
      return next
    })
  }

  async deleteConnection(key: MiotsuCredentialKey): Promise<void> {
    await this.mutateConnections((connections) =>
      connections.filter(
        (entry) =>
          !(
            entry.installationId === key.installationId &&
            entry.apiOrigin === key.apiOrigin &&
            entry.account === key.account
          )
      )
    )
  }

  async hasToken(key: MiotsuCredentialKey): Promise<boolean> {
    try {
      await readFile(this.credentialPath(key))
      return true
    } catch (error) {
      if (isMissingFile(error)) {
        return false
      }
      throw new MiotsuCredentialStoreError(
        'storage_failed',
        'Kairo could not read the saved Miotsu token.'
      )
    }
  }

  async saveToken(key: MiotsuCredentialKey, token: string): Promise<void> {
    const refusal = this.storageRefusal()
    if (refusal !== null) {
      throw new MiotsuCredentialStoreError(
        'keychain_unavailable',
        `Kairo cannot save the Miotsu token: ${refusal}`
      )
    }
    const store = this.secretStore()
    if (store === null) {
      throw new MiotsuCredentialStoreError(
        'keychain_unavailable',
        'Kairo cannot save the Miotsu token: this host has no credential store.'
      )
    }
    let sealed: Buffer
    try {
      sealed = await (store.encryptStringAsync?.(token) ??
        Promise.resolve(store.encryptString(token)))
    } catch {
      throw new MiotsuCredentialStoreError(
        'keychain_unavailable',
        'Kairo cannot save the Miotsu token: the OS keychain refused to seal it.'
      )
    }
    await stageCredentialFile(this.credentialPath(key), sealed, {
      createDirectory: true,
      syncFile: true
    })
  }

  async readToken(key: MiotsuCredentialKey): Promise<string | null> {
    let sealed: Buffer
    try {
      sealed = await readFile(this.credentialPath(key))
    } catch (error) {
      if (isMissingFile(error)) {
        return null
      }
      throw new MiotsuCredentialStoreError(
        'storage_failed',
        'Kairo could not read the saved Miotsu token.'
      )
    }
    const store = this.secretStore()
    if (store === null || !store.isEncryptionAvailable()) {
      throw new MiotsuCredentialStoreError(
        'keychain_unavailable',
        'Kairo cannot read the saved Miotsu token because the OS keychain is unavailable.'
      )
    }
    try {
      const token = store.decryptString(sealed)
      if (token.length === 0) {
        throw new Error('empty credential')
      }
      return token
    } catch {
      throw new MiotsuCredentialStoreError(
        'credential_unreadable',
        'Kairo could not decrypt the saved Miotsu token. Approve keychain access or reconnect.'
      )
    }
  }

  async deleteToken(key: MiotsuCredentialKey): Promise<void> {
    await rm(this.credentialPath(key), { force: true })
  }

  private credentialPath(key: MiotsuCredentialKey): string {
    return join(
      this.baseDirectory,
      'miotsu',
      CREDENTIALS_DIRECTORY,
      `${miotsuCredentialFileId(key)}.enc`
    )
  }

  private connectionsPath(): string {
    return join(this.baseDirectory, 'miotsu', CONNECTIONS_FILE)
  }

  private async readConnections(): Promise<MiotsuStoredConnection[]> {
    let text: string
    try {
      text = await readFile(this.connectionsPath(), 'utf-8')
    } catch (error) {
      if (isMissingFile(error)) {
        return []
      }
      throw new MiotsuCredentialStoreError(
        'storage_failed',
        'Kairo could not read the saved Miotsu connections.'
      )
    }
    try {
      return parseStoredMiotsuConnections(JSON.parse(text))
    } catch {
      return []
    }
  }

  private async mutateConnections(
    mutate: (connections: readonly MiotsuStoredConnection[]) => MiotsuStoredConnection[]
  ): Promise<void> {
    await inCredentialFileOrder(this.connectionsPath(), async () => {
      await this.writeConnections(mutate(await this.readConnections()))
    })
  }

  private async writeConnections(connections: readonly MiotsuStoredConnection[]): Promise<void> {
    try {
      await stageCredentialFile(
        this.connectionsPath(),
        JSON.stringify({ version: 1, connections }, null, 2),
        { createDirectory: true, syncFile: true }
      )
    } catch {
      throw new MiotsuCredentialStoreError(
        'storage_failed',
        'Kairo could not save the Miotsu connection record.'
      )
    }
  }
}

function defaultSecretStore(): SecretStore | null {
  return hasSecretStore() ? getSecretStore() : null
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}
