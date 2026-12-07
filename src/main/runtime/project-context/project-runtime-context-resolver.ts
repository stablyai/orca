import fs from 'node:fs/promises'
import path from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type { Project } from '../../../shared/project/project-types'
import type {
  ProjectMcpServerEntry,
  ProjectSecretConnectorsConfig,
  ProjectSecretDeclaration
} from '../../../shared/project/project-config-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  getConnectionExecutionHostId,
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import { getHostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'
import { mergeSecretDeclarations } from '../../credentials/project-secrets/project-runtime-secret-env'
import {
  mergeLayeredPlainAndSecretEnv,
  readGlobalSecretsSafe,
  resolveLayeredPlainEnvVarsWithSpecificity,
  resolveLayeredSecrets,
  selectWinningLayeredDeclarationsForPrincipal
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
  const setup = args.repoId
    ? store.getProjectHostSetups().find((entry) => entry.repoId === args.repoId)
    : undefined
  return setup ? (store.getProjects().find((entry) => entry.id === setup.projectId) ?? null) : null
}

function resolvePrimaryMemberRepoIds(
  store: ProjectRuntimeContextStore,
  project: Project
): string[] {
  const fromMembers = (project.members ?? [])
    .map((m) => m.repoId)
    .filter((id): id is string => Boolean(id))
  if (fromMembers.length > 0) {
    return [...new Set(fromMembers)]
  }
  return [
    ...new Set(
      store
        .getProjectHostSetups()
        .filter((s) => s.projectId === project.id)
        .map((s) => s.repoId)
        .filter((id): id is string => Boolean(id))
    )
  ]
}

function getSetupExecutionHostId(setup: {
  hostId?: string | null
  executionHostId?: string | null
  connectionId?: string | null
}): ExecutionHostId {
  return (
    normalizeExecutionHostId(setup.executionHostId ?? setup.hostId) ??
    getConnectionExecutionHostId(setup.connectionId)
  )
}

function resolveTargetExecutionHostId(
  store: ProjectRuntimeContextStore,
  repoId: string | undefined
): ExecutionHostId {
  const repo = repoId ? store.getRepo(repoId) : undefined
  if (repo) {
    return getRepoExecutionHostId(repo)
  }
  const setup = repoId ? store.getProjectHostSetups().find((e) => e.repoId === repoId) : undefined
  return setup ? getSetupExecutionHostId(setup) : LOCAL_EXECUTION_HOST_ID
}

async function readLocalOrcaYamlSecrets(
  store: ProjectRuntimeContextStore,
  repoId: string | undefined
): Promise<ProjectSecretDeclaration[] | undefined> {
  const repo = repoId ? store.getRepo(repoId) : undefined
  if (!repo?.path || getRepoRoutingConnectionId(repo)) {
    return undefined
  }
  try {
    return parseOrcaYaml(await fs.readFile(path.join(repo.path, 'orca.yaml'), 'utf8'))?.secrets
  } catch {
    return undefined
  }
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
    clearTimeout(timer)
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
  for (const [key, value] of Object.entries(projectEnv)) {
    if (processEnv && !(key in processEnv)) {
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

  const stage = args.stage ?? 'runtime'
  const primaryMemberRepoIds = resolvePrimaryMemberRepoIds(args.store, project)
  const yamlRepoId = args.repoId ?? primaryMemberRepoIds[0]
  const yamlSecrets = await readLocalOrcaYamlSecrets(args.store, yamlRepoId)
  const mergedDeclarations = mergeSecretDeclarations(
    project.config?.secretDeclarations,
    yamlSecrets
  )
  const globalSecrets = args.resolveSecrets
    ? { envVars: {}, secretDeclarations: [] }
    : await readGlobalSecretsSafe()

  const targetHostId = resolveTargetExecutionHostId(args.store, args.repoId)
  const projectRoots = [
    ...new Set([
      ...primaryMemberRepoIds
        .map((id) => args.store?.getRepo(id))
        .filter((r): r is NonNullable<typeof r> =>
          Boolean(r?.path && getRepoExecutionHostId(r) === targetHostId)
        )
        .map((r) => r.path),
      ...args.store
        .getProjectHostSetups()
        .filter((s) => s.projectId === project.id && getSetupExecutionHostId(s) === targetHostId)
        .map((s) => s.path)
        .filter((p): p is string => Boolean(p))
    ])
  ]
  const effectiveCwd = args.cwd ?? (yamlRepoId ? args.store.getRepo(yamlRepoId)?.path : undefined)
  const { effectiveGlobalDeclarations, effectiveProjectDeclarations, suppressedSpecificity } =
    selectWinningLayeredDeclarationsForPrincipal({
      globalDeclarations: globalSecrets.secretDeclarations,
      projectDeclarations: mergedDeclarations,
      cwd: effectiveCwd,
      projectRoots,
      stage,
      principal: args.principal
    })
  const layeredPlain = resolveLayeredPlainEnvVarsWithSpecificity({
    globalEnvVars: globalSecrets.envVars,
    projectEnvVars: project.config?.envVars,
    scopedEnvVars: project.config?.scopedEnvVars,
    cwd: effectiveCwd,
    projectRoots
  })
  const plainOnlyEnv = mergeLayeredPlainAndSecretEnv(layeredPlain, {
    resolvedEnv: {},
    resolvedSpecificity: {},
    suppressedSpecificity
  }).env
  const baseResult: ResolvedProjectRuntimeContext = {
    project,
    env: plainOnlyEnv,
    mcpServers: { ...project.config?.mcpServers },
    disabledSkills: { ...project.config?.disabledSkills },
    instructionsPath: project.config?.instructionsPath ?? null,
    primaryMemberRepoIds,
    missingRequiredSecrets: [],
    failedRequiredSecrets: [],
    timedOut: false
  }
  if (effectiveProjectDeclarations.length === 0 && effectiveGlobalDeclarations.length === 0) {
    return baseResult
  }

  const resolveFn =
    args.resolveSecrets ?? ((params) => getHostProjectSecretBindingStore().resolveEnv(params))
  const settled = await resolveWithOptionalTimeout(
    resolveLayeredSecrets({
      projectId: project.id,
      projectDeclarations: effectiveProjectDeclarations,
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
    return { ...baseResult, timedOut: true }
  }

  const missingRequiredSecrets = settled.value.entries
    .filter((e) => e.required && e.status === 'missing-binding')
    .map((e) => e.name)
  const failedRequiredSecrets = settled.value.entries
    .filter((e) => e.required && (e.status === 'resolution-failed' || e.status === 'ref-rejected'))
    .map((e) => ({ name: e.name, error: e.error }))
  const { env } = mergeLayeredPlainAndSecretEnv(layeredPlain, {
    ...settled.value,
    suppressedSpecificity: { ...suppressedSpecificity, ...settled.value.suppressedSpecificity }
  })
  if (missingRequiredSecrets.length > 0 || failedRequiredSecrets.length > 0) {
    console.warn('[project-runtime-context] unresolved required secrets', {
      projectId: project.id,
      principal: args.principal.kind,
      missingRequiredSecrets,
      failedRequiredSecrets: failedRequiredSecrets.map((item) => item.name)
    })
  }
  return { ...baseResult, env, missingRequiredSecrets, failedRequiredSecrets }
}
