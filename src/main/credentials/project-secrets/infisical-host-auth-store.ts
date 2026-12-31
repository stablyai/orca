import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import type { Project } from '#shared/project/project-types'
import {
  InfisicalConnector,
  InfisicalHostAuthSelectionSchema,
  type InfisicalHostAuthSet,
  type InfisicalAuthVerify
} from '#shared/project/secrets/infisical-secret-schema'
import type {
  InfisicalHostAuthState,
  InfisicalMachineAuthStatus
} from '#shared/project/secrets/project-secret-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { requireEncryptedSecretStore, sealProjectSecretString } from './project-secret-sealing'
import { stageCredentialFile } from '../credential-file-io'
import { isInfisicalMachineAccessToken } from './infisical-secret-provider'
import {
  infisicalEnvironmentMachine,
  InfisicalStoredMachine,
  machineCredential,
  trustedMachineDomain,
  verifyInfisicalConnection,
  verifyMachine,
  type MachineChange
} from './infisical-connection'

export type InfisicalHostAuthWrite = z.input<typeof InfisicalHostAuthSet>
export type InfisicalProjectRevision = Pick<Project, 'createdAt' | 'infisicalConnectorRevision'>
type UpdateConnector = (
  project: Project,
  connector: ProjectInfisicalConnector | undefined
) => Project

export function infisicalConnectorStamp(project: Project | undefined): string {
  const connector = project?.config?.secretConnectors?.infisical
  return JSON.stringify([
    project?.createdAt,
    project?.infisicalConnectorRevision,
    connector?.enabled,
    connector?.infisicalProjectId,
    connector?.environment,
    connector?.path
  ])
}

const AuthFile = lazyZodSchema(() =>
  z.strictObject({
    version: z.literal(1),
    entries: z.array(
      z.strictObject({
        projectId: z.string(),
        scope: z.string(),
        selection: InfisicalHostAuthSelectionSchema.nullable(),
        revision: z.string().uuid().optional(),
        machineScope: z.string().optional(),
        machine: InfisicalStoredMachine.optional()
      })
    )
  })
)

async function readFile(filePath: string): Promise<z.output<typeof AuthFile>> {
  try {
    const contents = await fs.readFile(filePath, 'utf8')
    return AuthFile.parse(JSON.parse(contents))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { version: 1, entries: [] }
    }
    throw new Error('Could not read the Infisical authentication selections on this host')
  }
}

type AuthEntry = z.output<typeof AuthFile>['entries'][number]
type Machine = NonNullable<AuthEntry['machine']>
type VerifyRequest = z.output<typeof InfisicalAuthVerify>

function entryFor(data: z.output<typeof AuthFile>, projectId: string) {
  return data.entries.find((item) => item.projectId === projectId)
}

function revisionFor(entry: AuthEntry | undefined): string | null {
  return entry?.revision ?? null
}

function currentMachine(entry: AuthEntry | undefined, project: Project | undefined) {
  return (entry?.machineScope ?? entry?.scope) ===
    infisicalProjectScope(project?.config?.secretConnectors?.infisical, project)
    ? entry?.machine
    : undefined
}

export async function readInfisicalAuthSnapshot(
  filePath: string,
  projectId: string,
  project: Project | undefined
) {
  const entry = entryFor(await readFile(filePath), projectId)
  const machine = currentMachine(entry, project)
  const { domain, token } = infisicalEnvironmentMachine()
  const status: InfisicalMachineAuthStatus = {
    revision: revisionFor(entry),
    source: machine?.source ?? 'environment',
    storedDomain: machine?.source === 'stored' ? machine.domain : undefined,
    storedInactive: machine?.source === 'stored' && entry?.selection?.mode !== 'machine',
    environmentDomain: domain,
    trustedDomain: process.env.INFISICAL_DOMAIN ? domain : undefined,
    environmentAvailable: Boolean(domain && token && isInfisicalMachineAccessToken(token))
  }
  return {
    state: authState(entry, project?.config?.secretConnectors?.infisical, project),
    machine: status
  }
}

export async function verifyInfisicalHostAuth(
  filePath: string,
  input: VerifyRequest,
  getProject: (id: string) => Project | undefined,
  signal?: AbortSignal
) {
  const project = getProject(input.projectId)
  const entry = entryFor(await readFile(filePath), input.projectId)
  const pinned = process.env.INFISICAL_DOMAIN
  const machine = currentMachine(entry, project)
  const change = input.connection.mode === 'machine' ? input.connection.change : undefined
  const environment =
    change?.action === 'environment' || (change?.action === 'keep' && machine?.source !== 'stored')
      ? infisicalEnvironmentMachine()
      : undefined
  const current = () =>
    !signal?.aborted &&
    pinned === process.env.INFISICAL_DOMAIN &&
    (!environment || isDeepStrictEqual(environment, infisicalEnvironmentMachine())) &&
    infisicalConnectorStamp(getProject(input.projectId)) === input.expectedConnectorStamp
  if (!project || !current() || revisionFor(entry) !== input.expectedAuthRevision) {
    throw new Error('infisical_connector_conflict')
  }
  const result =
    input.connection.mode === 'cli-session'
      ? await verifyInfisicalConnection(input.connection, signal)
      : await verifyMachine(machine, input.connection.change, signal)
  const after = entryFor(await readFile(filePath), input.projectId)
  if (!current() || !isDeepStrictEqual(after, entry)) {
    throw new Error('infisical_connector_conflict')
  }
  return result
}

export async function resolveInfisicalMachineHost(
  filePath: string,
  projectId: string,
  connector: ProjectInfisicalConnector,
  revision?: InfisicalProjectRevision
) {
  const entry = entryFor(await readFile(filePath), projectId)
  const machine =
    (entry?.machineScope ?? entry?.scope) === infisicalProjectScope(connector, revision)
      ? entry?.machine
      : undefined
  if (entry?.selection?.mode === 'cli-session' || (entry?.machine && !machine)) {
    return { domain: undefined, credentials: {}, pinned: true, environmentBacked: false }
  }
  try {
    const { domain, token } = await machineCredential(machine)
    const usable = token && isInfisicalMachineAccessToken(token)
    return {
      domain: usable ? domain : undefined,
      credentials: { INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: usable ? token : undefined },
      pinned: machine?.source === 'stored' || machine?.source === 'none',
      environmentBacked: !machine || machine.source === 'environment',
      credentialRevision: machine?.source === 'stored' ? entry?.revision : undefined
    }
  } catch {
    return {
      domain: undefined,
      credentials: {},
      pinned: true,
      environmentBacked: false,
      credentialRevision: entry?.revision
    }
  }
}

async function prepareMachine(
  previous: Machine | undefined,
  change: MachineChange,
  signal?: AbortSignal
): Promise<Machine | undefined> {
  if (change.action === 'remove') {
    return { source: 'none' }
  }
  if (change.action === 'replace') {
    try {
      requireEncryptedSecretStore()
    } catch {
      throw new Error('infisical_verify_vault-unavailable')
    }
  }
  const environment = infisicalEnvironmentMachine()
  const result = await verifyMachine(previous, change, signal)
  if (result.status !== 'verified') {
    throw new Error(`infisical_verify_${result.status}`)
  }
  if (change.action === 'replace') {
    const domain = trustedMachineDomain(change.domain)
    if (!domain) {
      throw new Error('infisical_verify_domain-untrusted')
    }
    try {
      return {
        source: 'stored',
        domain,
        sealed: await sealProjectSecretString(`${domain}\n${change.token}`)
      }
    } catch {
      throw new Error('infisical_verify_vault-unavailable')
    }
  }
  if (change.action === 'keep' && previous) {
    return previous
  }
  const { domain, token } = infisicalEnvironmentMachine()
  if (environment.domain !== domain || environment.token !== token) {
    throw new Error('infisical_connector_conflict')
  }
  if (!domain) {
    throw new Error('infisical_verify_domain-untrusted')
  }
  return { source: 'environment', domain }
}

export function infisicalProjectScope(
  connector: ProjectInfisicalConnector | undefined,
  revision: InfisicalProjectRevision | undefined
): string | undefined {
  const parsed = InfisicalConnector.safeParse(connector)
  if (!parsed.success || !parsed.data.enabled || !revision) {
    return undefined
  }
  const { infisicalProjectId, environment, path } = parsed.data
  // The catalog revision also invalidates consent after a change away and back to the same target.
  return JSON.stringify([
    revision.createdAt,
    revision.infisicalConnectorRevision ?? null,
    infisicalProjectId,
    environment,
    path
  ])
}

export async function readInfisicalHostAuth(
  filePath: string,
  projectId: string,
  connector: ProjectInfisicalConnector | undefined,
  revision: InfisicalProjectRevision | undefined
): Promise<InfisicalHostAuthState> {
  if (!connector?.enabled) {
    return { status: 'unconfigured', defaultMode: 'cli-session' }
  }
  return authState(entryFor(await readFile(filePath), projectId), connector, revision)
}

function authState(
  entry: AuthEntry | undefined,
  connector: ProjectInfisicalConnector | undefined,
  revision: InfisicalProjectRevision | undefined
): InfisicalHostAuthState {
  if (!connector?.enabled) {
    return { status: 'unconfigured', defaultMode: 'cli-session' }
  }
  if (!entry) {
    return revision?.infisicalConnectorRevision === undefined
      ? { status: 'legacy', selection: { mode: 'machine' } }
      : { status: 'unconfigured', defaultMode: 'cli-session' }
  }
  return entry.selection && entry.scope === infisicalProjectScope(connector, revision)
    ? { status: 'configured', selection: entry.selection }
    : { status: 'stale' }
}

export async function updateInfisicalHostAuth(
  filePath: string,
  input: z.output<typeof InfisicalHostAuthSet>,
  getProject: (projectId: string) => Project | undefined,
  publish: (write: () => Promise<void>) => Promise<void>,
  updateConnector?: UpdateConnector,
  signal?: AbortSignal,
  prepared?: PreparedAuth
): Promise<InfisicalHostAuthState> {
  const plan = prepared ?? (await prepareInfisicalAuth(filePath, input, getProject, signal))
  const data = await readFile(filePath)
  const entry = entryFor(data, input.projectId)
  let project = getProject(input.projectId)
  if (!plan.current(project) || !isDeepStrictEqual(entry, plan.entry)) {
    throw new Error('infisical_connector_conflict')
  }
  const { machine } = plan
  if (input.updateConnector) {
    if (!project || !updateConnector) {
      throw new Error('infisical_connector_conflict')
    }
    project = updateConnector(
      project,
      input.selection === null
        ? undefined
        : {
            enabled: true,
            infisicalProjectId: input.infisicalProjectId,
            environment: input.environment,
            path: input.path
          }
    )
  }
  const connector = project?.config?.secretConnectors?.infisical
  const savedStamp = infisicalConnectorStamp(project)
  const remaining = data.entries.filter((entry) => entry.projectId !== input.projectId)
  if (input.selection === null) {
    if (connector?.enabled) {
      throw new Error('Disconnect the Infisical connector before clearing its host selection')
    }
    // Keep an empty entry so restoring the shared connector cannot enable machine fallback.
    await publish(() =>
      stageCredentialFile(
        filePath,
        JSON.stringify({
          ...data,
          entries: [
            ...remaining,
            {
              projectId: input.projectId,
              scope: '',
              selection: null,
              ...(input.expectedAuthRevision !== undefined && { revision: randomUUID() })
            }
          ]
        }),
        {
          createDirectory: true,
          durable: true,
          shouldPublish: () =>
            plan.credentialsCurrent() &&
            infisicalConnectorStamp(getProject(input.projectId)) === savedStamp
        }
      ).then((written) => {
        if (!written) {
          throw new Error('infisical_connector_conflict')
        }
      })
    ).catch((error: unknown) => {
      if (
        !input.updateConnector &&
        error instanceof Error &&
        error.message === 'infisical_connector_conflict'
      ) {
        throw error
      }
      throw new Error(
        input.updateConnector
          ? 'infisical_disconnected_auth_write_failed'
          : 'infisical_auth_write_failed'
      )
    })
    if (infisicalConnectorStamp(getProject(input.projectId)) !== savedStamp) {
      throw new Error('infisical_connector_conflict')
    }
    return { status: 'unconfigured', defaultMode: 'cli-session' }
  }
  const scope = infisicalProjectScope(connector, project)
  if (
    !scope ||
    connector?.infisicalProjectId !== input.infisicalProjectId ||
    connector.environment !== input.environment ||
    connector.path !== input.path
  ) {
    throw new Error('infisical_connector_conflict')
  }
  const { selection, projectId } = input
  await publish(() =>
    stageCredentialFile(
      filePath,
      JSON.stringify({
        ...data,
        entries: [
          ...remaining,
          {
            projectId,
            scope,
            selection,
            machine,
            machineScope:
              selection.mode === 'cli-session' ? (entry?.machineScope ?? entry?.scope) : undefined,
            ...(input.expectedAuthRevision !== undefined && { revision: randomUUID() })
          }
        ]
      }),
      {
        createDirectory: true,
        durable: true,
        requirePrivateWindowsFile: Boolean(machine?.source === 'stored'),
        shouldPublish: () =>
          plan.credentialsCurrent() && infisicalConnectorStamp(getProject(projectId)) === savedStamp
      }
    ).then((written) => {
      if (!written) {
        throw new Error('infisical_connector_conflict')
      }
    })
  ).catch((error: unknown) => {
    if (
      !input.updateConnector &&
      error instanceof Error &&
      error.message === 'infisical_connector_conflict'
    ) {
      throw error
    }
    throw new Error(
      input.updateConnector
        ? 'infisical_connector_saved_auth_write_failed'
        : 'infisical_auth_write_failed'
    )
  })
  if (infisicalConnectorStamp(getProject(projectId)) !== savedStamp) {
    throw new Error('infisical_connector_conflict')
  }
  return { status: 'configured', selection }
}

type AuthInput = z.output<typeof InfisicalHostAuthSet>
type PreparedAuth = {
  entry: AuthEntry | undefined
  machine: Machine | undefined
  current: (project: Project | undefined) => boolean
  credentialsCurrent: () => boolean
}

export async function prepareInfisicalAuth(
  filePath: string,
  input: AuthInput,
  getProject: (id: string) => Project | undefined,
  signal?: AbortSignal
): Promise<PreparedAuth> {
  const entry = entryFor(await readFile(filePath), input.projectId)
  const project = getProject(input.projectId)
  const stamp = infisicalConnectorStamp(project)
  const revision = input.expectedAuthRevision
  if (
    signal?.aborted ||
    (revision !== undefined ? revision !== revisionFor(entry) : entry?.revision !== undefined) ||
    (input.expectedConnectorStamp !== undefined && input.expectedConnectorStamp !== stamp)
  ) {
    throw new Error('infisical_connector_conflict')
  }
  const change = 'machine' in input ? input.machine : undefined
  const previous = currentMachine(entry, project)
  const pinned = process.env.INFISICAL_DOMAIN
  const environment =
    change?.action === 'environment' || (change?.action === 'keep' && previous?.source !== 'stored')
      ? infisicalEnvironmentMachine()
      : undefined
  let machine: Machine | undefined
  if (input.selection?.mode === 'cli-session') {
    machine = entry?.machine
    if (revision !== undefined) {
      const result = await verifyInfisicalConnection(input.selection, signal)
      if (result.status !== 'verified') {
        throw new Error(`infisical_verify_${result.status}`)
      }
    }
  } else if (input.selection?.mode === 'machine' && change) {
    if (
      revision === undefined ||
      (change.action === 'keep' &&
        (!previous || (input.updateConnector && previous.source === 'stored')))
    ) {
      throw new Error('infisical_connector_conflict')
    }
    machine = await prepareMachine(previous, change, signal)
  } else if (revision !== undefined && input.selection?.mode === 'machine') {
    throw new Error('infisical_connector_conflict')
  }
  function credentialsCurrent() {
    return (
      !signal?.aborted &&
      process.env.INFISICAL_DOMAIN === pinned &&
      (!environment || isDeepStrictEqual(environment, infisicalEnvironmentMachine()))
    )
  }
  const current = (latest: Project | undefined) =>
    credentialsCurrent() && infisicalConnectorStamp(latest) === stamp
  if (!current(getProject(input.projectId))) {
    throw new Error('infisical_connector_conflict')
  }
  return { entry, machine, current, credentialsCurrent }
}
