import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Project } from '../../../shared/project/project-types'
import {
  bindingsForConnectors,
  previousScope,
  scopedBindings,
  takeScopedBinding
} from './project-secret-binding-scope'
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
import { foldBitbucketSshBindings } from './bitbucket-binding-fold'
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

  async listSummaries(
    projectId: string,
    project?: Project
  ): Promise<ProjectSecretBindingSummary[]> {
    await this.writeQueue
    return scopedBindings((await this.readFile()).bindings, projectId, project).map(
      summarizeSecretBinding
    )
  }

  setBinding(
    input: SetProjectSecretBindingInput,
    connectors?: ProjectSecretConnectorsConfig,
    project?: Project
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

      this.removeBinding(data, input.projectId, name, project)
      data.bindings.push(nextBinding)
      await this.writeFile(data)
      this.resolver.invalidate(input.projectId)
      return summarizeSecretBinding(nextBinding)
    })
  }

  private removeBinding(
    data: PersistedSecretBindingsFile,
    projectId: string,
    name: string,
    project?: Project
  ): boolean {
    const taken = takeScopedBinding(data.bindings, projectId, name, project)
    for (const target of taken.removed) {
      if (target.value.kind === 'host-vault') {
        delete data.sealedBlobs[target.value.sealedRef]
      }
    }
    data.bindings = taken.kept
    for (const removed of taken.removed) {
      this.resolver.invalidate(removed.projectId)
    }
    this.resolver.invalidate(taken.foldedProjectId)
    return taken.removed.length > 0
  }

  deleteBinding(projectId: string, name: string, project?: Project): Promise<boolean> {
    return this.runSerializedWrite(async () => {
      const data = await this.readFile()
      if (!this.removeBinding(data, projectId, name, project)) {
        return false
      }
      await this.writeFile(data)
      this.resolver.invalidate(projectId)
      return true
    })
  }

  /** Resolve secret values on the executing host. Never send the returned env across IPC. */
  async resolveEnv(
    args: {
      projectId: string
      declarations: readonly ProjectSecretDeclaration[]
      connectors?: ProjectSecretConnectorsConfig
      stage?: 'build' | 'runtime' | 'all'
      fresh?: boolean
    },
    project?: Project
  ): Promise<{
    ready: boolean
    resolvedEnv: Record<string, string>
    entries: ProjectSecretCheckEntry[]
  }> {
    if (args.declarations.length === 0) {
      return { ready: true, resolvedEnv: {}, entries: [] }
    }
    await this.writeQueue
    const data = await this.readFile()
    const bindings = bindingsForConnectors(
      scopedBindings(data.bindings, args.projectId, project),
      args.connectors
    )
    const result = await this.resolver.resolve({
      projectId: args.projectId,
      declarations: args.declarations,
      bindings,
      stage: args.stage,
      cacheSalt: JSON.stringify([args.connectors, previousScope(args.projectId, project)]),
      fresh: args.fresh
    })
    return { ready: result.ready, resolvedEnv: result.resolvedEnv, entries: result.entries }
  }

  /** Check secret readiness fail-closed; strips plaintext resolvedEnv before crossing IPC. */
  async checkReadiness(
    args: {
      projectId: string
      declarations: readonly ProjectSecretDeclaration[]
      connectors?: ProjectSecretConnectorsConfig
      fresh?: boolean
    },
    project?: Project
  ): Promise<ProjectSecretsReadinessSummary> {
    const result = await this.resolveEnv({ ...args, stage: 'all' }, project)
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
