import fs from 'node:fs/promises'
import { z } from 'zod'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import type { Project } from '#shared/project/project-types'
import {
  InfisicalConnector,
  InfisicalHostAuthSelectionSchema,
  type InfisicalHostAuthSet
} from '#shared/project/secrets/infisical-secret-schema'
import type { InfisicalHostAuthState } from '#shared/project/secrets/project-secret-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writePrivateSecretStoreFile } from './project-secret-sealing'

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
        selection: InfisicalHostAuthSelectionSchema.nullable()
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
  const data = await readFile(filePath)
  const entry = data.entries.find((item) => item.projectId === projectId)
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
  updateConnector?: UpdateConnector
): Promise<InfisicalHostAuthState> {
  const data = await readFile(filePath)
  let project = getProject(input.projectId)
  if (
    input.expectedConnectorStamp !== undefined &&
    input.expectedConnectorStamp !== infisicalConnectorStamp(project)
  ) {
    throw new Error('infisical_connector_conflict')
  }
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
      writePrivateSecretStoreFile(
        filePath,
        JSON.stringify({
          ...data,
          entries: [...remaining, { projectId: input.projectId, scope: '', selection: null }]
        })
      )
    ).catch(() => {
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
    writePrivateSecretStoreFile(
      filePath,
      JSON.stringify({ ...data, entries: [...remaining, { projectId, scope, selection }] })
    )
  ).catch(() => {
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
