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
import { mergeSecretDeclarations } from '../../credentials/project-secrets/project-runtime-secret-env'
import {
  mergeLayeredPlainAndSecretEnv,
  readGlobalSecretsSafe,
  resolveLayeredPlainEnvVarsWithSpecificity,
  resolveLayeredSecrets
} from '../../credentials/project-secrets/scoped-secret-resolution'
import type { ProjectSecretReadinessResult } from '../../../shared/project/secrets/project-secret-types'

export type ProjectRuntimePrincipal =
  | { kind: 'user-terminal' }
  | { kind: 'agent' }
  | { kind: 'bot'; isOwnerTurn: boolean; secretGrants?: readonly string[] }

export type ProjectRuntimeContextStore = Pick<
  Store,
  'getRepo' | 'getProjects' | 'getProjectHostSetups'
>

export type ResolveProjectRuntimeContextArgs = {
  store: ProjectRuntimeContextStore | undefined
  repoId?: string
  projectId?: string
  /** Optional working directory for matching folder-scoped env vars and secrets. */
  cwd?: string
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
  if (principal.kind === 'user-terminal') {
    return [...declarations]
  }
  if (principal.kind === 'agent') {
    return declarations.filter((decl) => decl.agentExposure !== 'sealed')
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
  const yamlSecrets = await readLocalOrcaYamlSecrets(args.store, yamlRepoId)
  const mergedDeclarations = mergeSecretDeclarations(
    project.config?.secretDeclarations,
    yamlSecrets
  )
  const effectiveDeclarations = filterDeclarationsForPrincipal(mergedDeclarations, args.principal)
  const globalSecrets = args.resolveSecrets
    ? { envVars: {}, secretDeclarations: [] }
    : await readGlobalSecretsSafe()
  const effectiveGlobalDeclarations = filterDeclarationsForPrincipal(
    globalSecrets.secretDeclarations,
    args.principal
  )

  const projectRoots = [
    ...new Set([
      ...primaryMemberRepoIds
        .map((id) => args.store?.getRepo(id)?.path)
        .filter((p): p is string => Boolean(p)),
      ...args.store
        .getProjectHostSetups()
        .filter((s) => s.projectId === project.id)
        .map((s) => s.path)
        .filter((p): p is string => Boolean(p))
    ])
  ]
  const effectiveCwd = args.cwd ?? (yamlRepoId ? args.store.getRepo(yamlRepoId)?.path : undefined)

  const layeredPlain = resolveLayeredPlainEnvVarsWithSpecificity({
    globalEnvVars: globalSecrets.envVars,
    projectEnvVars: project.config?.envVars,
    scopedEnvVars: project.config?.scopedEnvVars,
    cwd: effectiveCwd,
    projectRoots
  })

  const baseResult = {
    project,
    mcpServers: { ...project.config?.mcpServers },
    disabledSkills: { ...project.config?.disabledSkills },
    instructionsPath: project.config?.instructionsPath ?? null,
    primaryMemberRepoIds
  }

  if (effectiveDeclarations.length === 0 && effectiveGlobalDeclarations.length === 0) {
    return {
      ...baseResult,
      env: layeredPlain.env,
      missingRequiredSecrets: [],
      failedRequiredSecrets: [],
      timedOut: false
    }
  }

  const stage = args.stage ?? 'runtime'
  const resolveFn =
    args.resolveSecrets ?? ((params) => getHostProjectSecretBindingStore().resolveEnv(params))

  const settled = await resolveWithOptionalTimeout(
    resolveLayeredSecrets({
      projectId: project.id,
      projectDeclarations: effectiveDeclarations,
      globalDeclarations: effectiveGlobalDeclarations,
      connectors: project.config?.secretConnectors,
      stage,
      cwd: effectiveCwd,
      projectRoots,
      resolveFn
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
      env: layeredPlain.env,
      missingRequiredSecrets: [],
      failedRequiredSecrets: [],
      timedOut: true
    }
  }

  const missingRequiredSecrets: string[] = []
  const failedRequiredSecrets: { name: string; error?: string }[] = []
  for (const entry of settled.value.entries) {
    if (!entry.required) {
      continue
    }
    if (entry.status === 'missing-binding') {
      missingRequiredSecrets.push(entry.name)
    } else if (entry.status === 'resolution-failed' || entry.status === 'ref-rejected') {
      failedRequiredSecrets.push({ name: entry.name, error: entry.error })
    }
  }
  const { env } = mergeLayeredPlainAndSecretEnv(layeredPlain, settled.value)
  if (missingRequiredSecrets.length > 0 || failedRequiredSecrets.length > 0) {
    console.warn('[project-runtime-context] unresolved required secrets', {
      projectId: project.id,
      principal: args.principal.kind,
      missingRequiredSecrets,
      failedRequiredSecrets: failedRequiredSecrets.map((item) => item.name)
    })
  }
  return { ...baseResult, env, missingRequiredSecrets, failedRequiredSecrets, timedOut: false }
}
