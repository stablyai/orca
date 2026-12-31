import fs from 'node:fs/promises'
import path from 'node:path'
import { AGENT_OWN_FOLDER_ENV } from '../../ai-vault/scan-service/session-scanner-service-env'
import type { Store } from '../../persistence/loading-store/store'
import type { Project } from '../../../shared/project/project-types'
import type {
  ProjectMcpServerEntry,
  ProjectSecretConnectorsConfig,
  ProjectSecretDeclaration
} from '../../../shared/project/project-config-types'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import {
  captureInfisicalProject,
  getHostProjectSecretBindingStore
} from '../../credentials/project-secrets/host-project-secret-binding-store'
import type { InfisicalProjectRevision } from '../../credentials/project-secrets/infisical-host-auth-store'
import {
  isAllowedProjectSecretEnvName,
  mergeSecretDeclarations,
  projectSecretEnvToDelete,
  isDeletedProjectEnvKey
} from '../../credentials/project-secrets/project-runtime-secret-env'
import type { ProjectSecretReadinessResult } from '../../../shared/project/secrets/project-secret-types'

type ProjectRuntimePrincipal =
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
    projectRevision?: InfisicalProjectRevision
    isProjectCurrent?: () => boolean
    deadline?: number
    declarations: readonly ProjectSecretDeclaration[]
    connectors?: ProjectSecretConnectorsConfig
    stage: 'build' | 'runtime'
  }) => Promise<ProjectSecretReadinessResult>
}

type ResolvedProjectRuntimeContext = {
  project: Project | null
  env: Record<string, string>
  envToDelete: readonly string[]
  secretEnvNames?: string[]
  missingRequiredSecrets: string[]
  failedRequiredSecrets: { name: string; error?: string }[]
  timedOut: boolean
  timedOutRequired?: boolean
  mcpServers: Record<string, ProjectMcpServerEntry>
  disabledSkills: Record<string, boolean>
  instructionsPath: string | null
  primaryMemberRepoIds: string[]
}

// Projects share one config across hosts, and Codex refuses to start on a missing CODEX_HOME.
const UNUSABLE_WITH_WINDOWS_PATH = new Set<string>([
  ...AGENT_OWN_FOLDER_ENV,
  'CODEX_SQLITE_HOME',
  'MIMOCODE_HOME',
  'OPENCODE_CONFIG_DIR',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR'
])

// Only `C:\x`, `C:/x` and `\\server\x`: a value starting with slashes is an ordinary POSIX path.
const isWindowsPathOnPosix = (name: string, value: string): boolean =>
  process.platform !== 'win32' &&
  UNUSABLE_WITH_WINDOWS_PATH.has(name) &&
  /^(?:[a-z]:[\\/]|\\\\)/i.test(value)

const EMPTY_CONTEXT: ResolvedProjectRuntimeContext = {
  project: null,
  env: {},
  envToDelete: [],
  missingRequiredSecrets: [],
  failedRequiredSecrets: [],
  timedOut: false,
  mcpServers: {},
  disabledSkills: {},
  instructionsPath: null,
  primaryMemberRepoIds: []
}

export function findProject(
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

/** Windows variable names ignore case, so two spellings are one variable there. */
const envNameIdentity = (name: string): string =>
  process.platform === 'win32' ? name.toUpperCase() : name

function projectEnvMissingFrom(
  env: Record<string, string | undefined> | undefined,
  projectEnv: Record<string, string>
): Record<string, string> {
  const present = new Set(Object.keys(env ?? {}).map(envNameIdentity))
  return Object.fromEntries(
    Object.entries(projectEnv).filter(([key]) => !present.has(envNameIdentity(key)))
  )
}

export function mergeProjectEnvDefaults(
  projectEnv: Record<string, string>,
  spawnOptions: { env?: Record<string, string> },
  processEnv?: Record<string, string | undefined>
): void {
  if (Object.keys(projectEnv).length === 0) {
    return
  }
  spawnOptions.env = {
    ...projectEnvMissingFrom(spawnOptions.env, projectEnv),
    ...spawnOptions.env
  }
  if (processEnv) {
    Object.assign(processEnv, projectEnvMissingFrom(processEnv, projectEnv))
  }
}

function applyResolvedProjectSecrets(
  context: ResolvedProjectRuntimeContext,
  resolved: Record<string, string>,
  entries: ProjectSecretReadinessResult['entries'],
  projectId: string,
  principal: ProjectRuntimePrincipal['kind'],
  setEnv: (key: string, value: string) => void
): void {
  const { missingRequiredSecrets, failedRequiredSecrets, envToDelete } = context
  for (const [key, value] of Object.entries(resolved)) {
    if (isAllowedProjectSecretEnvName(key) && !isDeletedProjectEnvKey(key, envToDelete)) {
      setEnv(key, value)
      context.secretEnvNames ??= []
      context.secretEnvNames.push(key)
    }
  }

  for (const entry of entries) {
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
      projectId,
      principal,
      missingRequiredSecrets,
      failedRequiredSecrets: failedRequiredSecrets.map((item) => item.name)
    })
  }
}

export async function resolveProjectRuntimeContext(
  args: ResolveProjectRuntimeContextArgs
): Promise<ResolvedProjectRuntimeContext> {
  const { store } = args
  if (!store || (!args.projectId && !args.repoId)) {
    return EMPTY_CONTEXT
  }
  const { project, projectRevision, isProjectCurrent } = captureInfisicalProject(() =>
    findProject(store, args)
  )
  if (!project) {
    return EMPTY_CONTEXT
  }
  const primaryMemberRepoIds = resolvePrimaryMemberRepoIds(store, project)
  const yamlRepoId = args.repoId ?? primaryMemberRepoIds[0]
  // Only Project Settings can request secrets for native Chat, never an untrusted checkout.
  const yamlSecrets =
    args.principal.kind === 'chat' ? undefined : await readLocalOrcaYamlSecrets(store, yamlRepoId)
  const mergedDeclarations = mergeSecretDeclarations(
    project.config?.secretDeclarations,
    yamlSecrets
  )
  const effectiveDeclarations = filterDeclarationsForPrincipal(mergedDeclarations, args.principal)

  const env: Record<string, string> = {}
  const envToDelete = projectSecretEnvToDelete(project.config?.secretConnectors)
  const spellings = new Map<string, string>()
  const setEnv = (key: string, value: string): void => {
    const identity = envNameIdentity(key)
    delete env[spellings.get(identity) ?? key]
    spellings.set(identity, key)
    env[key] = value
  }
  for (const [key, value] of Object.entries(project.config?.envVars ?? {})) {
    if (
      isAllowedProjectSecretEnvName(key) &&
      !isWindowsPathOnPosix(key, value) &&
      !isDeletedProjectEnvKey(key, envToDelete)
    ) {
      setEnv(key, value)
    }
  }

  const context: ResolvedProjectRuntimeContext = {
    project,
    env,
    envToDelete,
    missingRequiredSecrets: [],
    failedRequiredSecrets: [],
    timedOut: false,
    mcpServers: { ...project.config?.mcpServers },
    disabledSkills: { ...project.config?.disabledSkills },
    instructionsPath: project.config?.instructionsPath ?? null,
    primaryMemberRepoIds
  }

  if (effectiveDeclarations.length === 0) {
    return context
  }

  const stage = args.stage ?? 'runtime'
  const secretStore = getHostProjectSecretBindingStore()
  const resolveFn = args.resolveSecrets ?? ((params) => secretStore.resolveEnv(params))

  const active = effectiveDeclarations.filter(
    ({ stage: scope = 'runtime' }) => scope === 'both' || scope === stage
  )
  const required = active.filter((decl) => decl.required !== false)
  // A slow optional provider must not discard a required value that was ready in time.
  const split =
    args.principal.kind === 'chat' &&
    (args.timeoutMs ?? 0) > 0 &&
    required.length > 0 &&
    required.length < active.length
  const deadline = args.timeoutMs && args.timeoutMs > 0 ? Date.now() + args.timeoutMs : undefined
  const resolve = (declarations: ProjectSecretDeclaration[]) =>
    resolveFn({
      projectId: project.id,
      projectRevision,
      isProjectCurrent,
      deadline,
      declarations,
      connectors: project.config?.secretConnectors,
      stage
    }).catch((error: unknown): ProjectSecretReadinessResult => {
      if (!envToDelete.length) {
        throw error
      }
      return {
        ready: false,
        resolvedEnv: {},
        entries: declarations
          .filter((decl) => active.includes(decl))
          .map((decl) => ({
            name: decl.name,
            required: decl.required !== false,
            status: 'resolution-failed',
            error: 'Could not resolve project secrets on this host'
          }))
      }
    })
  const settled = await resolveWithOptionalTimeout(
    resolve(split ? required : effectiveDeclarations),
    args.timeoutMs
  )

  if (settled.timedOut) {
    console.warn('[project-runtime-context] secret resolution timed out', {
      projectId: project.id,
      principal: args.principal.kind,
      timeoutMs: args.timeoutMs
    })
    return { ...context, timedOut: true, timedOutRequired: required.length > 0 }
  }

  const result = settled.value
  let resolved = result.resolvedEnv
  if (split && result.ready) {
    const generation = args.resolveSecrets ? undefined : secretStore.bindingGeneration(project.id)
    const optional = active.filter((decl) => decl.required === false)
    const remaining = (deadline ?? 0) - Date.now()
    const extra =
      remaining > 0 ? await resolveWithOptionalTimeout(resolve(optional), remaining) : null
    if (!extra || extra.timedOut) {
      context.timedOut = true
      context.timedOutRequired = false
    } else {
      resolved = { ...resolved, ...extra.value.resolvedEnv }
    }
    if (
      !isProjectCurrent() ||
      (!args.resolveSecrets && secretStore.bindingGeneration(project.id) !== generation)
    ) {
      const entries = [...result.entries, ...(extra && !extra.timedOut ? extra.value.entries : [])]
      for (const entry of entries) {
        if (entry.providerKind === 'infisical' && entry.status === 'resolved') {
          delete resolved[entry.name]
          entry.status = 'resolution-failed'
          entry.error = 'The Infisical configuration changed during lookup. Retry on this host.'
        }
      }
    }
  }
  applyResolvedProjectSecrets(
    context,
    resolved,
    result.entries,
    project.id,
    args.principal.kind,
    setEnv
  )

  return context
}
