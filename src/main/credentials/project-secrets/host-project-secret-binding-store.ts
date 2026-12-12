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
import type { SetProjectSecretBindingInput } from './project-secret-binding-input'
import { foldBitbucketSshBindings, takeBindingWithShadows } from './bitbucket-binding-fold'
import { rekeyProjectSecretBindings } from './project-secret-binding-rekey'
import {
  sealProjectSecretString,
  unsealProjectSecretString,
  writePrivateSecretStoreFile
} from './project-secret-sealing'

type PersistedSecretBindingsFile = {
  version: 1
  bindings: HostProjectSecretBinding[]
  /** Base64-encoded encrypted blobs keyed by `sealedRef`. Never leaves this host. */
  sealedBlobs: Record<string, string>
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

  private async readFile(): Promise<PersistedSecretBindingsFile> {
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
          bindings: foldBitbucketSshBindings(bindings),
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
    await writePrivateSecretStoreFile(this.getFilePath(), JSON.stringify(data, null, 2))
  }

  // Why: a Project ID succession moves bindings in the background; reads must not see the old IDs.
  private async readFileAfterWrites(): Promise<PersistedSecretBindingsFile> {
    await this.writeQueue
    return this.readFile()
  }

  async listSummaries(projectId: string): Promise<ProjectSecretBindingSummary[]> {
    const data = await this.readFileAfterWrites()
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
        data.sealedBlobs[sealedRef] = await sealProjectSecretString(input.literalValue)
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
      await this.writeFile(data)
      this.resolver.invalidate(input.projectId)
      return summarizeSecretBinding(nextBinding)
    })
  }

  deleteBinding(projectId: string, name: string): Promise<boolean> {
    return this.runSerializedWrite(async () => {
      const data = await this.readFile()
      const taken = takeBindingWithShadows(data.bindings, projectId, name)
      if (taken.removed.length === 0) {
        return false
      }
      for (const target of taken.removed) {
        if (target.value.kind === 'host-vault') {
          delete data.sealedBlobs[target.value.sealedRef]
        }
      }
      data.bindings = taken.kept
      await this.writeFile(data)
      this.resolver.invalidate(projectId)
      this.resolver.invalidate(taken.foldedProjectId)
      return true
    })
  }

  /** Moves bindings to their Project's new ID; a binding already under the new ID and name wins. */
  followRenamedProjects(remappedProjectIds: ReadonlyMap<string, string>): Promise<void> {
    return this.runSerializedWrite(async () => {
      const data = await this.readFile()
      const bindings = rekeyProjectSecretBindings(data.bindings, (projectId) =>
        typeof projectId === 'string' ? (remappedProjectIds.get(projectId) ?? projectId) : projectId
      )
      if (bindings === data.bindings) {
        return
      }
      await this.writeFile({ ...data, bindings })
      bindings.forEach((entry, index) => {
        if (entry !== data.bindings[index]) {
          this.resolver.invalidate(data.bindings[index].projectId)
          this.resolver.invalidate(entry.projectId)
        }
      })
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
    const data = await this.readFileAfterWrites()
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
