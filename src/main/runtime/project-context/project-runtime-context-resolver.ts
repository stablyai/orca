import fs from 'node:fs/promises'
import path from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type { Project } from '../../../shared/project/project-types'
import type {
  ProjectMcpServerEntry,
  ProjectSecretConnectorsConfig,
  ProjectSecretDeclaration
} from '../../../shared/project/project-config-types'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import { getHostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'
import {
  isAllowedProjectSecretEnvName,
  mergeSecretDeclarations
} from '../../credentials/project-secrets/project-runtime-secret-env'
import type { ProjectSecretReadinessResult } from '../../../shared/project/secrets/project-secret-types'

export type ProjectRuntimePrincipal =
  | { kind: 'user-terminal' }
  | { kind: 'agent' }
  | { kind: 'chat' }
  | { kind: 'bot'; isOwnerTurn: boolean; secretGrants?: readonly string[] }

export type ProjectRuntimeContextStore = Pick<
  Store,
  'getRepo' | 'getProjects' | 'getProjectHostSetups'
>

export type ResolveProjectRuntimeContextArgs = {
  store: ProjectRuntimeContextStore | undefined
  repoId?: string
  projectId?: string
  principal: ProjectRuntimePrincipal
  stage?: 'build' | 'runtime'
  /** Optional wall-clock budget for external secret resolution so interactive terminals never hang. */
  timeoutMs?: number
  resolveSecrets?: (args: {
    projectId: string
    declarations: readonly ProjectSecretDeclaration[]
    connectors?: ProjectSecretConnectorsConfig
    stage: 'build' | 'runtime'
  }) => Promise<ProjectSecretReadinessResult>
}

export type ResolvedProjectRuntimeContext = {
  project: Project | null
  env: Record<string, string>
  missingRequiredSecrets: string[]
  failedRequiredSecrets: { name: string; error?: string }[]
  timedOut: boolean
  timedOutRequired?: boolean
  mcpServers: Record<string, ProjectMcpServerEntry>
  disabledSkills: Record<string, boolean>
  instructionsPath: string | null
  primaryMemberRepoIds: string[]
}

const EMPTY_CONTEXT: ResolvedProjectRuntimeContext = {
  project: null,
  env: {},
  missingRequiredSecrets: [],
  failedRequiredSecrets: [],
  timedOut: false,
  mcpServers: {},
  disabledSkills: {},
  instructionsPath: null,
  primaryMemberRepoIds: []
}

function findProject(
  store: ProjectRuntimeContextStore,
  args: { projectId?: string; repoId?: string }
): Project | null {
  if (args.projectId) {
    return store.getProjects().find((entry) => entry.id === args.projectId) ?? null
  }
  if (!args.repoId) {
    return null
  }
  const setup = store.getProjectHostSetups().find((entry) => entry.repoId === args.repoId)
  if (!setup) {
    return null
  }
  return store.getProjects().find((entry) => entry.id === setup.projectId) ?? null
}

function resolvePrimaryMemberRepoIds(
  store: ProjectRuntimeContextStore,
  project: Project
): string[] {
  const repoIds: string[] = []
  const seen = new Set<string>()
  const add = (id: string | undefined) => {
    if (id && !seen.has(id)) {
      seen.add(id)
      repoIds.push(id)
    }
  }
  for (const member of project.members ?? []) {
    add(member.repoId)
  }
  if (repoIds.length === 0) {
    for (const setup of store.getProjectHostSetups()) {
      if (setup.projectId === project.id) {
        add(setup.repoId)
      }
    }
  }
  return repoIds
}

async function readLocalOrcaYamlSecrets(
  store: ProjectRuntimeContextStore,
  repoId: string | undefined
): Promise<ProjectSecretDeclaration[] | undefined> {
  if (!repoId) {
    return undefined
  }
  const repo = store.getRepo(repoId)
  if (!repo?.path || getRepoRoutingConnectionId(repo)) {
    return undefined
  }
  try {
    const raw = await fs.readFile(path.join(repo.path, 'orca.yaml'), 'utf8')
    return parseOrcaYaml(raw)?.secrets
  } catch {
    return undefined
  }
}

function filterDeclarationsForPrincipal(
  declarations: readonly ProjectSecretDeclaration[],
  principal: ProjectRuntimePrincipal
): ProjectSecretDeclaration[] {
  if (principal.kind !== 'bot') {
    return [...declarations]
  }
  if (!principal.isOwnerTurn) {
    return []
  }
  const grants = new Set((principal.secretGrants ?? []).map((name) => name.trim()).filter(Boolean))
  if (grants.size === 0) {
    return []
  }
  return declarations
    .filter((decl) => grants.has(decl.name))
    .map((decl) => ({ ...decl, required: true }))
}

async function resolveWithOptionalTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number | undefined
): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  if (!timeoutMs || timeoutMs <= 0) {
    return { timedOut: false, value: await promise }
  }
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

export function mergeProjectEnvDefaults(
  projectEnv: Record<string, string>,
  spawnOptions: { env?: Record<string, string> },
  processEnv?: Record<string, string | undefined>
): void {
  if (Object.keys(projectEnv).length === 0) {
    return
  }
  spawnOptions.env = { ...projectEnv, ...spawnOptions.env }
  if (!processEnv) {
    return
  }
  for (const [key, value] of Object.entries(projectEnv)) {
    if (!(key in processEnv)) {
      processEnv[key] = value
    }
  }
}

export async function resolveProjectRuntimeContext(
  args: ResolveProjectRuntimeContextArgs
): Promise<ResolvedProjectRuntimeContext> {
  if (!args.store || (!args.projectId && !args.repoId)) {
    return EMPTY_CONTEXT
  }
  const project = findProject(args.store, args)
  if (!project) {
    return EMPTY_CONTEXT
  }

  const primaryMemberRepoIds = resolvePrimaryMemberRepoIds(args.store, project)
  const yamlRepoId = args.repoId ?? primaryMemberRepoIds[0]
  // Only Project Settings can request secrets for native Chat, never an untrusted checkout.
  const yamlSecrets =
    args.principal.kind === 'chat'
      ? undefined
      : await readLocalOrcaYamlSecrets(args.store, yamlRepoId)
  const mergedDeclarations = mergeSecretDeclarations(
    project.config?.secretDeclarations,
    yamlSecrets
  )
  const effectiveDeclarations = filterDeclarationsForPrincipal(mergedDeclarations, args.principal)

  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(project.config?.envVars ?? {})) {
    if (isAllowedProjectSecretEnvName(key)) {
      env[key] = value
    }
  }

  const baseResult = {
    project,
    mcpServers: { ...project.config?.mcpServers },
    disabledSkills: { ...project.config?.disabledSkills },
    instructionsPath: project.config?.instructionsPath ?? null,
    primaryMemberRepoIds
  }

  if (effectiveDeclarations.length === 0) {
    return {
      ...baseResult,
      env,
      missingRequiredSecrets: [],
      failedRequiredSecrets: [],
      timedOut: false
    }
  }

  const stage = args.stage ?? 'runtime'
  const resolveFn =
    args.resolveSecrets ?? ((params) => getHostProjectSecretBindingStore().resolveEnv(params))

  const settled = await resolveWithOptionalTimeout(
    resolveFn({
      projectId: project.id,
      declarations: effectiveDeclarations,
      connectors: project.config?.secretConnectors,
      stage
    }),
    args.timeoutMs
  )

  if (settled.timedOut) {
    console.warn('[project-runtime-context] secret resolution timed out', {
      projectId: project.id,
      principal: args.principal.kind,
      timeoutMs: args.timeoutMs
    })
    return {
      ...baseResult,
      env,
      missingRequiredSecrets: [],
      failedRequiredSecrets: [],
      timedOut: true,
      timedOutRequired: effectiveDeclarations.some(
        ({ required, stage: scope = 'runtime' }) =>
          required !== false && (scope === 'both' || scope === stage)
      )
    }
  }

  const result = settled.value
  for (const [key, value] of Object.entries(result.resolvedEnv)) {
    if (isAllowedProjectSecretEnvName(key)) {
      env[key] = value
    }
  }

  const missingRequiredSecrets: string[] = []
  const failedRequiredSecrets: { name: string; error?: string }[] = []
  for (const entry of result.entries) {
    if (!entry.required) {
      continue
    }
    if (entry.status === 'missing-binding') {
      missingRequiredSecrets.push(entry.name)
    } else if (entry.status === 'resolution-failed' || entry.status === 'ref-rejected') {
      failedRequiredSecrets.push({ name: entry.name, error: entry.error })
    }
  }

  if (missingRequiredSecrets.length > 0 || failedRequiredSecrets.length > 0) {
    console.warn('[project-runtime-context] unresolved required secrets', {
      projectId: project.id,
      principal: args.principal.kind,
      missingRequiredSecrets,
      failedRequiredSecrets: failedRequiredSecrets.map((item) => item.name)
    })
  }

  return {
    ...baseResult,
    env,
    missingRequiredSecrets,
    failedRequiredSecrets,
    timedOut: false
  }
}
