import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type {
  ProjectSecretConnectorsConfig,
  ProjectSecretDeclaration
} from '../../../shared/project/project-config-types'
import {
  summarizeSecretBinding,
  type HostProjectSecretBinding,
  type HostSecretBindingValue,
  type ProjectSecretBindingSummary,
  type ProjectSecretCheckEntry
} from '../../../shared/project/secrets/project-secret-types'
import { getSecretStore, hasSecretStore } from '../../../shared/secure-storage/secret-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { ProjectSecretResolver } from './project-secret-resolver'

type PersistedSecretBindingsFile = {
  version: 1
  bindings: HostProjectSecretBinding[]
  /** Base64-encoded encrypted blobs keyed by `sealedRef`. Never leaves this host. */
  sealedBlobs: Record<string, string>
}

export type SetProjectSecretBindingInput =
  | {
      projectId: string
      name: string
      kind: 'host-vault'
      literalValue: string
    }
  | {
      projectId: string
      name: string
      kind: 'aws-secrets-manager'
      secretId: string
      jsonKey?: string
      region?: string
      profile?: string
    }
  | {
      projectId: string
      name: string
      kind: 'onepassword'
      reference: string
      account?: string
    }
  | {
      projectId: string
      name: string
      kind: 'host-env'
      envVarName: string
    }

export type ProjectSecretsReadinessSummary = {
  ready: boolean
  entries: ProjectSecretCheckEntry[]
  protectionGap: string | null
}

const BINDINGS_FILE_NAME = 'project-secret-bindings.json'

async function sealString(plainText: string): Promise<string> {
  if (!hasSecretStore()) {
    throw new Error('Host secret storage is not initialized')
  }
  const store = getSecretStore()
  if (!store.isEncryptionAvailable() || store.describeProtectionGap() !== null) {
    throw new Error(store.describeProtectionGap() ?? 'Host OS-keychain encryption is unavailable')
  }
  const cipher = store.encryptStringAsync
    ? await store.encryptStringAsync(plainText)
    : store.encryptString(plainText)
  return cipher.toString('base64')
}

function unsealString(cipherB64: string): string {
  const store = getSecretStore()
  return store.decryptString(Buffer.from(cipherB64, 'base64'))
}

function emptyFile(): PersistedSecretBindingsFile {
  return { version: 1, bindings: [], sealedBlobs: {} }
}

/** Host-local persistent store for Project secret bindings.
 * All literal secrets are sealed via the host SecretStore and never cross IPC/RPC. */
export class HostProjectSecretBindingStore {
  private readonly resolver: ProjectSecretResolver
  private writeQueue: Promise<void> = Promise.resolve()

  private runSerializedWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(task, task)
    this.writeQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  constructor(private readonly filePath?: string) {
    this.resolver = new ProjectSecretResolver({
      readHostVaultSecret: async (sealedRef) => {
        const blob = (await this.readFile()).sealedBlobs[sealedRef]
        return blob ? unsealString(blob) : null
      }
    })
  }

  private getFilePath(): string {
    return this.filePath ?? path.join(getProfileUserDataPath(), BINDINGS_FILE_NAME)
  }

  private async readFile(): Promise<PersistedSecretBindingsFile> {
    try {
      const raw = await fs.readFile(this.getFilePath(), 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parsed is verified non-null object
        const record = parsed as Partial<PersistedSecretBindingsFile>
        return {
          version: 1,
          bindings: Array.isArray(record.bindings) ? record.bindings : [],
          sealedBlobs:
            record.sealedBlobs && typeof record.sealedBlobs === 'object' ? record.sealedBlobs : {}
        }
      }
    } catch {
      // Missing or unreadable file starts empty.
    }
    return emptyFile()
  }

  private async writeFile(data: PersistedSecretBindingsFile): Promise<void> {
    const targetPath = this.getFilePath()
    await fs.mkdir(path.dirname(targetPath), { recursive: true })
    const tmpPath = `${targetPath}.${crypto.randomUUID()}.tmp`
    await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    await fs.rename(tmpPath, targetPath)
  }

  async listSummaries(projectId: string): Promise<ProjectSecretBindingSummary[]> {
    const data = await this.readFile()
    return data.bindings
      .filter((entry) => entry.projectId === projectId)
      .map(summarizeSecretBinding)
  }

  setBinding(input: SetProjectSecretBindingInput): Promise<ProjectSecretBindingSummary> {
    return this.runSerializedWrite(async () => {
      const name = input.name.trim()
      if (!name) {
        throw new Error('Secret name is required')
      }
      const data = await this.readFile()
      const existing = data.bindings.find(
        (entry) => entry.projectId === input.projectId && entry.name === name
      )
      if (existing?.value.kind === 'host-vault') {
        delete data.sealedBlobs[existing.value.sealedRef]
      }

      let value: HostSecretBindingValue
      if (input.kind === 'host-vault') {
        const sealedRef = `sb_${crypto.randomUUID()}`
        data.sealedBlobs[sealedRef] = await sealString(input.literalValue)
        value = { kind: 'host-vault', sealedRef }
      } else if (input.kind === 'aws-secrets-manager') {
        const secretId = input.secretId.trim()
        if (!secretId) {
          throw new Error('AWS Secrets Manager secretId is required')
        }
        value = {
          kind: 'aws-secrets-manager',
          secretId,
          ...(input.jsonKey?.trim() ? { jsonKey: input.jsonKey.trim() } : {}),
          ...(input.region?.trim() ? { region: input.region.trim() } : {}),
          ...(input.profile?.trim() ? { profile: input.profile.trim() } : {})
        }
      } else if (input.kind === 'onepassword') {
        const reference = input.reference.trim()
        if (!reference.startsWith('op://')) {
          throw new Error('1Password reference must start with op://')
        }
        value = {
          kind: 'onepassword',
          reference,
          ...(input.account?.trim() ? { account: input.account.trim() } : {})
        }
      } else {
        const envVarName = input.envVarName.trim()
        if (!envVarName) {
          throw new Error('Host environment variable name is required')
        }
        value = { kind: 'host-env', envVarName }
      }

      const nextBinding: HostProjectSecretBinding = {
        projectId: input.projectId,
        hostId: LOCAL_EXECUTION_HOST_ID,
        name,
        value,
        updatedAt: Date.now()
      }

      data.bindings = [
        ...data.bindings.filter(
          (entry) => !(entry.projectId === input.projectId && entry.name === name)
        ),
        nextBinding
      ]
      await this.writeFile(data)
      this.resolver.invalidate(input.projectId)
      return summarizeSecretBinding(nextBinding)
    })
  }

  deleteBinding(projectId: string, name: string): Promise<boolean> {
    return this.runSerializedWrite(async () => {
      const data = await this.readFile()
      const target = data.bindings.find(
        (entry) => entry.projectId === projectId && entry.name === name
      )
      if (!target) {
        return false
      }
      if (target.value.kind === 'host-vault') {
        delete data.sealedBlobs[target.value.sealedRef]
      }
      data.bindings = data.bindings.filter(
        (entry) => !(entry.projectId === projectId && entry.name === name)
      )
      await this.writeFile(data)
      this.resolver.invalidate(projectId)
      return true
    })
  }

  /** Resolve secret values on the executing host. Never send the returned env across IPC. */
  async resolveEnv(args: {
    projectId: string
    declarations: readonly ProjectSecretDeclaration[]
    connectors?: ProjectSecretConnectorsConfig
    stage?: 'build' | 'runtime' | 'all'
    fresh?: boolean
  }): Promise<{
    ready: boolean
    resolvedEnv: Record<string, string>
    entries: ProjectSecretCheckEntry[]
  }> {
    if (args.declarations.length === 0) {
      return { ready: true, resolvedEnv: {}, entries: [] }
    }
    const data = await this.readFile()
    const awsConn = args.connectors?.awsSecretsManager
    const opConn = args.connectors?.onepassword
    const bindings = data.bindings
      .filter((entry) => {
        if (entry.projectId !== args.projectId) {
          return false
        }
        if (entry.value.kind === 'aws-secrets-manager' && !awsConn?.enabled) {
          return false
        }
        if (entry.value.kind === 'onepassword' && !opConn?.enabled) {
          return false
        }
        return true
      })
      .map((entry): HostProjectSecretBinding => {
        if (entry.value.kind === 'aws-secrets-manager' && awsConn?.enabled) {
          return {
            ...entry,
            value: {
              ...entry.value,
              region: entry.value.region || awsConn.region,
              ...(entry.value.profile || awsConn.localProfile
                ? { profile: entry.value.profile || awsConn.localProfile }
                : {})
            }
          }
        }
        if (entry.value.kind === 'onepassword' && opConn?.enabled && !entry.value.account) {
          return {
            ...entry,
            value: {
              ...entry.value,
              ...(opConn.account ? { account: opConn.account } : {})
            }
          }
        }
        return entry
      })
    const result = await this.resolver.resolve({
      projectId: args.projectId,
      declarations: args.declarations,
      bindings,
      stage: args.stage,
      cacheSalt: JSON.stringify(args.connectors ?? null),
      fresh: args.fresh
    })
    return { ready: result.ready, resolvedEnv: result.resolvedEnv, entries: result.entries }
  }

  /** Check secret readiness fail-closed; strips plaintext resolvedEnv before crossing IPC. */
  async checkReadiness(args: {
    projectId: string
    declarations: readonly ProjectSecretDeclaration[]
    connectors?: ProjectSecretConnectorsConfig
    fresh?: boolean
  }): Promise<ProjectSecretsReadinessSummary> {
    const result = await this.resolveEnv({ ...args, stage: 'all' })
    const protectionGap = hasSecretStore() ? getSecretStore().describeProtectionGap() : null
    return { ready: result.ready, entries: result.entries, protectionGap }
  }
}

let sharedBindingStore: HostProjectSecretBindingStore | null = null

export function getHostProjectSecretBindingStore(): HostProjectSecretBindingStore {
  if (!sharedBindingStore) {
    sharedBindingStore = new HostProjectSecretBindingStore()
  }
  return sharedBindingStore
}
