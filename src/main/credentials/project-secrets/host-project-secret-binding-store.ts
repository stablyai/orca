import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type {
  ProjectSecretConnectorsConfig,
  ProjectSecretDeclaration
} from '#shared/project/project-config-types'
import {
  BITWARDEN_ITEM_ID_RE,
  summarizeSecretBinding,
  type HostProjectSecretBinding,
  type HostSecretBindingValue,
  type ProjectSecretBindingSummary,
  type ProjectSecretCheckEntry,
  type ProjectSecretReadinessResult
} from '#shared/project/secrets/project-secret-types'
import { getSecretStore, hasSecretStore } from '#shared/secure-storage/secret-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { ProjectSecretResolver } from './project-secret-resolver'
import { foldLegacyRemoteBindings, takeBindingWithShadows } from './bitbucket-binding-fold'
import {
  sealProjectSecretString,
  unsealProjectSecretString,
  writePrivateSecretStoreFile
} from './project-secret-sealing'

type ProjectSecretRead = {
  projectId: string
  declarations: readonly ProjectSecretDeclaration[]
  connectors?: ProjectSecretConnectorsConfig
  fresh?: boolean
}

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
  | { projectId: string; name: string; kind: 'bitwarden'; itemId: string; sessionKey: string }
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

function emptyFile(): PersistedSecretBindingsFile {
  return { version: 1, bindings: [], sealedBlobs: {} }
}

/** Host-local persistent store for Project secret bindings.
 * All literal secrets are sealed via the host SecretStore and never cross IPC/RPC. */
export class HostProjectSecretBindingStore {
  private readonly resolver: ProjectSecretResolver
  private publishing: readonly string[] = []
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
        return blob ? unsealProjectSecretString(blob) : null
      }
    })
  }

  private getFilePath(): string {
    return this.filePath ?? path.join(getProfileUserDataPath(), BINDINGS_FILE_NAME)
  }

  private async readFile(forWrite = false): Promise<PersistedSecretBindingsFile> {
    try {
      const raw = await fs.readFile(this.getFilePath(), 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parsed is verified non-null object
        const record = parsed as Partial<PersistedSecretBindingsFile>
        const rawBindings = Array.isArray(record.bindings) ? record.bindings : []
        // Strip legacy plaintext hint fields from persisted host-vault bindings on read.
        const bindings = rawBindings.map((entry) =>
          entry.value.kind === 'host-vault'
            ? { ...entry, value: { kind: 'host-vault' as const, sealedRef: entry.value.sealedRef } }
            : entry
        )
        return {
          version: 1,
          bindings: foldLegacyRemoteBindings(bindings),
          sealedBlobs:
            record.sealedBlobs && typeof record.sealedBlobs === 'object' ? record.sealedBlobs : {}
        }
      }
    } catch (error) {
      // A write replaces the whole file, so starting one from a failed read would erase every binding.
      if (forWrite && !isDefinitiveAbsence(error)) {
        throw new Error(`Could not read ${BINDINGS_FILE_NAME}, so no secrets were changed.`, {
          cause: error
        })
      }
    }
    return emptyFile()
  }

  private async writeFile(data: PersistedSecretBindingsFile, ...ids: string[]): Promise<void> {
    // The rename can be visible while the serialized writer is still syncing the directory.
    this.publishing = ids
    try {
      await writePrivateSecretStoreFile(this.getFilePath(), JSON.stringify(data, null, 2))
    } finally {
      this.publishing = []
      ids.forEach((id) => this.resolver.invalidate(id))
    }
  }

  async listSummaries(projectId: string): Promise<ProjectSecretBindingSummary[]> {
    const data = await this.readFile()
    return data.bindings
      .filter((entry) => entry.projectId === projectId)
      .map(summarizeSecretBinding)
  }

  setBinding(
    input: SetProjectSecretBindingInput,
    connectors?: ProjectSecretConnectorsConfig
  ): Promise<ProjectSecretBindingSummary> {
    return this.runSerializedWrite(async () => {
      const name = input.name.trim()
      if (!name) {
        throw new Error('Secret name is required')
      }
      if (connectors !== undefined) {
        if (input.kind === 'aws-secrets-manager' && !connectors.awsSecretsManager?.enabled) {
          throw new Error('AWS Secrets Manager connector is disconnected for this project')
        }
        if (input.kind === 'onepassword' && !connectors.onepassword?.enabled) {
          throw new Error('1Password connector is disconnected for this project')
        }
      }
      const data = await this.readFile(true)
      const existing = data.bindings.find(
        (entry) => entry.projectId === input.projectId && entry.name === name
      )
      if (existing?.value.kind === 'host-vault' || existing?.value.kind === 'bitwarden') {
        delete data.sealedBlobs[existing.value.sealedRef]
      }

      let value: HostSecretBindingValue
      if (input.kind === 'host-vault') {
        const sealedRef = `sb_${crypto.randomUUID()}`
        data.sealedBlobs[sealedRef] = await sealProjectSecretString(input.literalValue)
        value = { kind: 'host-vault', sealedRef }
      } else if (input.kind === 'bitwarden') {
        const itemId = typeof input.itemId === 'string' ? input.itemId.trim().toLowerCase() : ''
        if (!BITWARDEN_ITEM_ID_RE.test(itemId)) {
          throw new Error('Invalid Bitwarden item ID. Enter a login item UUID.')
        }
        const sessionKey = typeof input.sessionKey === 'string' ? input.sessionKey.trim() : ''
        if (!sessionKey || /[\s\0]/.test(sessionKey)) {
          throw new Error('Enter the session key from bw unlock --raw.')
        }
        const sealedRef = `sb_${crypto.randomUUID()}`
        data.sealedBlobs[sealedRef] = await sealProjectSecretString(sessionKey)
        value = { kind: 'bitwarden', itemId, sealedRef }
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
      } else if (input.kind === 'host-env') {
        const envVarName = input.envVarName.trim()
        if (!envVarName) {
          throw new Error('Host environment variable name is required')
        }
        value = { kind: 'host-env', envVarName }
      } else {
        throw new Error('Unsupported secret binding kind')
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
      await this.writeFile(data, input.projectId)
      return summarizeSecretBinding(nextBinding)
    })
  }

  deleteBinding(projectId: string, name: string): Promise<boolean> {
    return this.runSerializedWrite(async () => {
      const data = await this.readFile(true)
      const taken = takeBindingWithShadows(data.bindings, projectId, name)
      if (taken.removed.length === 0) {
        return false
      }
      for (const target of taken.removed) {
        if (target.value.kind === 'host-vault' || target.value.kind === 'bitwarden') {
          delete data.sealedBlobs[target.value.sealedRef]
        }
      }
      data.bindings = taken.kept
      await this.writeFile(data, projectId, taken.foldedProjectId)
      return true
    })
  }

  bindingGeneration(projectId: string): string | undefined {
    return this.publishing.includes(projectId) ? undefined : this.resolver.generationFor(projectId)
  }

  /** Resolve secret values on the executing host. Never send the returned env across IPC. */
  async resolveEnv(
    args: ProjectSecretRead & { stage?: 'build' | 'runtime' | 'all'; signal?: AbortSignal }
  ): Promise<ProjectSecretReadinessResult> {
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
      signal: args.signal,
      cacheSalt: JSON.stringify(args.connectors ?? null),
      fresh: args.fresh
    })
    return { ready: result.ready, resolvedEnv: result.resolvedEnv, entries: result.entries }
  }

  /** Check secret readiness fail-closed; strips plaintext resolvedEnv before crossing IPC. */
  async checkReadiness(args: ProjectSecretRead): Promise<ProjectSecretsReadinessSummary> {
    const result = await this.resolveEnv({ ...args, stage: 'all' })
    const protectionGap = hasSecretStore()
      ? getSecretStore().describeProtectionGap()
      : 'Host secret storage is not initialized'
    return { ready: result.ready, entries: result.entries, protectionGap }
  }
}

let sharedBindingStore: HostProjectSecretBindingStore | null = null

export function getHostProjectSecretBindingStore(): HostProjectSecretBindingStore {
  return (sharedBindingStore ??= new HostProjectSecretBindingStore())
}
