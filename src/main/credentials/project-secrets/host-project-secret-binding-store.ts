import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type {
  ProjectSecretConnectorsConfig,
  ProjectSecretDeclaration
} from '../../../shared/project/project-config-types'
import {
  discardObsoleteInfisicalValues,
  summarizeSecretBinding,
  type HostProjectSecretBinding,
  type HostSecretBindingValue,
  type InfisicalHostAuthState,
  type ProjectSecretBindingSummary,
  type ProjectSecretCheckEntry,
  type ProjectSecretReadinessResult,
  type SetProjectSecretBindingInput
} from '../../../shared/project/secrets/project-secret-types'
import {
  InfisicalBindingInput,
  InfisicalHostAuthSet
} from '#shared/project/secrets/infisical-secret-schema'
import type { Project } from '#shared/project/project-types'
import {
  readInfisicalHostAuth,
  prepareInfisicalAuth,
  readInfisicalAuthSnapshot,
  resolveInfisicalMachineHost,
  verifyInfisicalHostAuth,
  updateInfisicalHostAuth,
  infisicalProjectScope,
  type InfisicalProjectRevision,
  type InfisicalHostAuthWrite
} from './infisical-host-auth-store'
import { projectSecretEnvToDelete } from './project-runtime-secret-env'
import { getSecretStore, hasSecretStore } from '../../../shared/secure-storage/secret-store'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { ProjectSecretResolver } from './project-secret-resolver'
import { infisicalEnvironmentMachine, trustedMachineDomain } from './infisical-connection'
import { isInfisicalMachineAccessToken } from './infisical-secret-provider'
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
  projectRevision?: InfisicalProjectRevision
  isProjectCurrent?: () => boolean
  allowInfisicalCliSession?: boolean
  deadline?: number
  fresh?: boolean
}

export function captureInfisicalProject(getProject: () => Project | null | undefined) {
  const project = getProject() ?? undefined
  const connector = project?.config?.secretConnectors?.infisical
  const scope = infisicalProjectScope(connector, project)
  return {
    project,
    projectRevision: project && {
      createdAt: project.createdAt,
      infisicalConnectorRevision: project.infisicalConnectorRevision
    },
    isProjectCurrent: () => {
      const current = getProject()
      return (
        current?.id === project?.id &&
        infisicalProjectScope(
          current?.config?.secretConnectors?.infisical,
          current ?? undefined
        ) === scope
      )
    }
  }
}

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

  private getInfisicalAuthFilePath(): string {
    return path.join(path.dirname(this.getFilePath()), 'project-infisical-auth.json')
  }

  getInfisicalAuth(
    projectId: string,
    project: Project | undefined
  ): Promise<InfisicalHostAuthState> {
    return readInfisicalHostAuth(
      this.getInfisicalAuthFilePath(),
      projectId,
      project?.config?.secretConnectors?.infisical,
      project
    )
  }

  setInfisicalAuth(
    request: InfisicalHostAuthWrite,
    getProject: (projectId: string) => Project | undefined,
    updateConnector?: Parameters<typeof updateInfisicalHostAuth>[4],
    signal?: AbortSignal
  ): Promise<InfisicalHostAuthState> {
    const parsed = InfisicalHostAuthSet.safeParse(request)
    if (!parsed.success) {
      throw new Error('Invalid Infisical host authentication selection')
    }
    return prepareInfisicalAuth(
      this.getInfisicalAuthFilePath(),
      parsed.data,
      getProject,
      signal
    ).then((prepared) =>
      this.runSerializedWrite(() =>
        updateInfisicalHostAuth(
          this.getInfisicalAuthFilePath(),
          parsed.data,
          getProject,
          (write) => this.publish(write, [parsed.data.projectId]),
          updateConnector,
          signal,
          prepared
        )
      )
    )
  }

  getInfisicalAuthSnapshot(projectId: string, project: Project | undefined) {
    return readInfisicalAuthSnapshot(this.getInfisicalAuthFilePath(), projectId, project)
  }

  verifyInfisicalAuth(
    request: Parameters<typeof verifyInfisicalHostAuth>[1],
    getProject: Parameters<typeof verifyInfisicalHostAuth>[2],
    signal?: AbortSignal
  ) {
    return verifyInfisicalHostAuth(this.getInfisicalAuthFilePath(), request, getProject, signal)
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
          bindings: foldLegacyRemoteBindings(bindings),
          sealedBlobs:
            record.sealedBlobs && typeof record.sealedBlobs === 'object' ? record.sealedBlobs : {}
        }
      }
    } catch {
      // Missing or unreadable file starts empty.
    }
    return emptyFile()
  }

  private async writeFile(data: PersistedSecretBindingsFile, ...ids: string[]): Promise<void> {
    await this.publish(
      () => writePrivateSecretStoreFile(this.getFilePath(), JSON.stringify(data, null, 2)),
      ids
    )
  }

  private async publish(write: () => Promise<void>, ids: readonly string[]): Promise<void> {
    // The rename can be visible while the serialized writer is still syncing the directory.
    this.publishing = ids
    try {
      await write()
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
    request: SetProjectSecretBindingInput,
    connectors?: ProjectSecretConnectorsConfig
  ): Promise<ProjectSecretBindingSummary> {
    return this.runSerializedWrite(async () => {
      let input = request
      if (request.kind === 'infisical') {
        const parsed = InfisicalBindingInput.safeParse(request)
        if (!parsed.success) {
          throw new Error('Invalid Infisical binding')
        }
        input = parsed.data
      }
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
      if (input.kind === 'infisical' && !connectors?.infisical?.enabled) {
        throw new Error('Infisical connector is disconnected for this project')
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
      } else if (input.kind === 'infisical') {
        const { secretKey, environment, path } = input
        value = {
          kind: 'infisical',
          secretKey,
          ...(environment !== undefined ? { environment } : {}),
          ...(path !== undefined ? { path } : {})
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
      await this.writeFile(data, projectId, taken.foldedProjectId)
      return true
    })
  }

  bindingGeneration(projectId: string): string | undefined {
    return this.publishing.includes(projectId) ? undefined : this.resolver.generationFor(projectId)
  }

  /** Resolve secret values on the executing host. Never send the returned env across IPC. */
  async resolveEnv(
    args: ProjectSecretRead & { stage?: 'build' | 'runtime' | 'all' }
  ): Promise<ProjectSecretReadinessResult> {
    if (args.declarations.length === 0) {
      return { ready: true, resolvedEnv: {}, entries: [] }
    }
    const generation = this.bindingGeneration(args.projectId)
    const data = await this.readFile()
    const awsConn = args.connectors?.awsSecretsManager
    const opConn = args.connectors?.onepassword
    const infisical = args.connectors?.infisical
    const activeNames = new Set(
      args.declarations
        .filter(
          ({ stage = 'runtime' }) =>
            args.stage === 'all' || stage === 'both' || stage === (args.stage ?? 'runtime')
        )
        .map(({ name }) => name)
    )
    const canSkipAuthRead =
      args.allowInfisicalCliSession === false &&
      !data.bindings.some(
        (binding) =>
          binding.projectId === args.projectId &&
          binding.value.kind === 'infisical' &&
          activeNames.has(binding.name)
      )
    const infisicalAuth =
      infisical?.enabled && !canSkipAuthRead
        ? await readInfisicalHostAuth(
            this.getInfisicalAuthFilePath(),
            args.projectId,
            infisical,
            args.projectRevision
          )
        : undefined
    const bindings = data.bindings
      .filter((entry) => {
        if (entry.projectId !== args.projectId) {
          return false
        }
        if (entry.value.kind === 'aws-secrets-manager' && !awsConn?.enabled) {
          return false
        }
        if (
          (entry.value.kind === 'infisical' && !infisical?.enabled) ||
          (entry.value.kind === 'onepassword' && !opConn?.enabled)
        ) {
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
    const selectedAuth =
      infisicalAuth && infisical?.enabled
        ? await this.resolveInfisicalAuth(infisicalAuth, infisical, args)
        : undefined
    const auth =
      canSkipAuthRead ||
      (selectedAuth?.mode === 'cli-session' && args.allowInfisicalCliSession === false)
        ? { mode: 'refused' as const }
        : selectedAuth
    const isCurrent = (expected: string | undefined) =>
      expected !== undefined &&
      this.bindingGeneration(args.projectId) === expected &&
      args.isProjectCurrent?.() !== false &&
      (auth?.mode !== 'cli-session' || auth.domain === process.env.INFISICAL_DOMAIN) &&
      (auth?.mode !== 'machine' || machineHostStillCurrent(auth.host))
    const currentAtStart = !auth || isCurrent(generation)
    const pending = this.resolver.resolve({
      projectId: args.projectId,
      declarations: args.declarations,
      bindings,
      stage: args.stage,
      ...(infisical?.enabled && auth
        ? {
            infisical: {
              infisicalProjectId: infisical.infisicalProjectId,
              environment: infisical.environment,
              path: infisical.path,
              auth: currentAtStart ? auth : { mode: 'stale' }
            },
            envToDelete: projectSecretEnvToDelete(args.connectors)
          }
        : {}),
      fresh: args.fresh
    })
    // Scope tracking in resolve may advance its generation synchronously before provider I/O.
    const resolvingGeneration = this.bindingGeneration(args.projectId)
    const result = await pending
    if (!auth || (currentAtStart && isCurrent(resolvingGeneration))) {
      return result
    }
    return discardObsoleteInfisicalValues(result)
  }

  private async resolveInfisicalAuth(
    state: InfisicalHostAuthState,
    connector: NonNullable<NonNullable<ProjectSecretRead['connectors']>['infisical']>,
    args: ProjectSecretRead
  ) {
    if (state.status === 'configured' && state.selection.mode === 'cli-session') {
      return { ...state.selection, domain: process.env.INFISICAL_DOMAIN, deadline: args.deadline }
    }
    if (state.status !== 'configured' && state.status !== 'legacy') {
      return { mode: state.status } as const
    }
    return {
      mode: 'machine',
      host: {
        ...(await resolveInfisicalMachineHost(
          this.getInfisicalAuthFilePath(),
          args.projectId,
          connector,
          args.projectRevision
        )),
        deadline: args.deadline
      }
    } as const
  }

  /** Check secret readiness fail-closed; strips plaintext resolvedEnv before crossing IPC. */
  async checkReadiness(args: ProjectSecretRead): Promise<ProjectSecretsReadinessSummary> {
    const result = await this.resolveEnv({ ...args, stage: 'all', fresh: true })
    const protectionGap = hasSecretStore()
      ? getSecretStore().describeProtectionGap()
      : 'Host secret storage is not initialized'
    return { ready: result.ready, entries: result.entries, protectionGap }
  }
}

function machineHostStillCurrent(
  host: Awaited<ReturnType<typeof resolveInfisicalMachineHost>>
): boolean {
  const token = host.credentials.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN
  if (!token || !host.domain) {
    return true
  }
  if (!isInfisicalMachineAccessToken(token)) {
    return false
  }
  if (!host.environmentBacked) {
    return trustedMachineDomain(host.domain) === host.domain
  }
  const current = infisicalEnvironmentMachine()
  return current.domain === host.domain && current.token === token
}

let sharedBindingStore: HostProjectSecretBindingStore | null = null

export function getHostProjectSecretBindingStore(): HostProjectSecretBindingStore {
  return (sharedBindingStore ??= new HostProjectSecretBindingStore())
}
