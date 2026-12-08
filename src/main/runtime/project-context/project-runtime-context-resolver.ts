import fs from 'node:fs/promises'
import path from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type { Project } from '../../../shared/project/project-types'
import type {
  ProjectMcpServerEntry,
  ProjectSecretDeclaration
} from '../../../shared/project/project-config-types'
import * as execHost from '../../../shared/execution-host/execution-host'
import { resolveGitCommonDirectory } from '../../../shared/git/metadata/git-common-directory'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import { normalizeMatchPath } from '../../../shared/project/secrets/secret-scope-matching'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import { getHostProjectSecretBindingStore } from '../../credentials/project-secrets/host-project-secret-binding-store'
import { mergeSecretDeclarations } from '../../credentials/project-secrets/project-runtime-secret-env'
import * as scoped from '../../credentials/project-secrets/scoped-secret-resolution'

export type ProjectRuntimePrincipal = scoped.SecretPrincipalFilter

export type ProjectRuntimeContextStore = Pick<
  Store,
  'getRepo' | 'getProjects' | 'getProjectHostSetups'
> &
  Partial<Pick<Store, 'getAllWorktreeMeta' | 'getAllWorktreeMetaForHost'>>

export type ResolveProjectRuntimeContextArgs = {
  store: ProjectRuntimeContextStore | undefined
  repoId?: string
  projectId?: string
  cwd?: string
  principal: ProjectRuntimePrincipal
  stage?: 'build' | 'runtime'
  timeoutMs?: number
  resolveSecrets?: scoped.ResolveBindingsFn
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

const setupHostId = (s: {
  hostId?: string | null
  executionHostId?: string | null
  connectionId?: string | null
}): execHost.ExecutionHostId =>
  execHost.normalizeExecutionHostId(s.executionHostId ?? s.hostId) ??
  execHost.getConnectionExecutionHostId(s.connectionId)

function resolvePrimaryMemberRepoIds(
  store: ProjectRuntimeContextStore,
  project: Project
): string[] {
  const memberIds = (project.members ?? []).map((m) => m.repoId).filter(Boolean) as string[]
  const ids =
    memberIds.length > 0
      ? memberIds
      : (store
          .getProjectHostSetups()
          .filter((s) => s.projectId === project.id)
          .map((s) => s.repoId)
          .filter(Boolean) as string[])
  return [...new Set(ids)]
}

const readLocalOrcaYamlSecrets = (
  store: ProjectRuntimeContextStore,
  repoId: string | undefined
): Promise<ProjectSecretDeclaration[] | undefined> => {
  const repo = repoId ? store.getRepo(repoId) : undefined
  return !repo?.path || execHost.getRepoRoutingConnectionId(repo)
    ? Promise.resolve(undefined)
    : fs
        .readFile(path.join(repo.path, 'orca.yaml'), 'utf8')
        .then((raw) => parseOrcaYaml(raw)?.secrets)
        .catch(() => undefined)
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

function collectStoreWorktreeRoots(
  store: ProjectRuntimeContextStore,
  repoIds: readonly string[],
  targetHostId: execHost.ExecutionHostId
): string[] {
  const repoIdSet = new Set(repoIds)
  const ids = store.getAllWorktreeMetaForHost
    ? repoIds.flatMap((id) => Object.keys(store.getAllWorktreeMetaForHost!(targetHostId, id)))
    : Object.entries(store.getAllWorktreeMeta?.() ?? {})
        .filter(
          ([, m]) =>
            (execHost.normalizeExecutionHostId(m.hostId) ?? execHost.LOCAL_EXECUTION_HOST_ID) ===
            targetHostId
        )
        .map(([id]) => id)
  return ids
    .map(splitWorktreeIdForFilesystem)
    .filter((p): p is NonNullable<typeof p> =>
      Boolean(p && repoIdSet.has(p.repoId) && p.worktreePath)
    )
    .map((p) => p.worktreePath)
}

async function resolveLinkedGitWorktreeRoot(
  cwd: string | undefined,
  knownRoots: readonly string[]
): Promise<string | null> {
  if (!cwd?.trim() || knownRoots.length === 0) {
    return null
  }
  const ci = process.platform === 'win32' || process.platform === 'darwin'
  const toKey = (p: string): string =>
    ci ? normalizeMatchPath(p).toLowerCase() : normalizeMatchPath(p)
  const rootKeys = new Set(knownRoots.map(toKey))
  const cwdKey = toKey(cwd)
  if ([...rootKeys].some((k) => cwdKey === k || cwdKey.startsWith(k.endsWith('/') ? k : `${k}/`))) {
    return null
  }
  for (let dir = path.resolve(cwd), prev = ''; dir !== prev; prev = dir, dir = path.dirname(dir)) {
    const commonDir = await resolveGitCommonDirectory(dir).catch(() => null)
    if (commonDir) {
      return rootKeys.has(toKey(path.dirname(commonDir))) || rootKeys.has(toKey(commonDir))
        ? dir
        : null
    }
  }
  return null
}

export async function resolveProjectRuntimeContext(
  args: ResolveProjectRuntimeContextArgs
): Promise<ResolvedProjectRuntimeContext> {
  const { store } = args
  const setupForRepo = args.repoId
    ? store?.getProjectHostSetups().find((e) => e.repoId === args.repoId)
    : undefined
  const projectId = args.projectId ?? setupForRepo?.projectId
  const project =
    store && projectId ? (store.getProjects().find((e) => e.id === projectId) ?? null) : null
  if (!project || !store) {
    return EMPTY_CONTEXT
  }
  const stage = args.stage ?? 'runtime'
  const primaryMemberRepoIds = resolvePrimaryMemberRepoIds(store, project)
  const yamlRepoId = args.repoId ?? primaryMemberRepoIds[0]
  const [yamlSecrets, globalSecrets] = await Promise.all([
    readLocalOrcaYamlSecrets(store, yamlRepoId),
    args.resolveSecrets
      ? Promise.resolve({ envVars: {}, secretDeclarations: [] })
      : scoped.readGlobalSecretsSafe()
  ])
  const mergedDeclarations = mergeSecretDeclarations(
    project.config?.secretDeclarations,
    yamlSecrets
  )
  const targetRepo = args.repoId ? store.getRepo(args.repoId) : undefined
  const targetHostId = targetRepo
    ? execHost.getRepoExecutionHostId(targetRepo)
    : setupForRepo
      ? setupHostId(setupForRepo)
      : execHost.LOCAL_EXECUTION_HOST_ID
  const memberRepoIds = [
    ...new Set([...primaryMemberRepoIds, ...(args.repoId ? [args.repoId] : [])])
  ]
  const baseRoots = [
    ...new Set([
      ...memberRepoIds
        .map((id) => store.getRepo(id))
        .filter((r): r is NonNullable<typeof r> =>
          Boolean(r?.path && execHost.getRepoExecutionHostId(r) === targetHostId)
        )
        .map((r) => r.path),
      ...store
        .getProjectHostSetups()
        .filter((s) => s.projectId === project.id && setupHostId(s) === targetHostId && s.path)
        .map((s) => s.path!),
      ...collectStoreWorktreeRoots(store, memberRepoIds, targetHostId)
    ])
  ]
  const effectiveCwd = args.cwd ?? (yamlRepoId ? store.getRepo(yamlRepoId)?.path : undefined)
  const linkedRoot =
    targetHostId === execHost.LOCAL_EXECUTION_HOST_ID
      ? await resolveLinkedGitWorktreeRoot(effectiveCwd, baseRoots)
      : null
  const projectRoots = linkedRoot ? [...new Set([...baseRoots, linkedRoot])] : baseRoots
  const { effectiveGlobalDeclarations, effectiveProjectDeclarations, suppressedSpecificity } =
    scoped.selectWinningLayeredDeclarationsForPrincipal({
      globalDeclarations: globalSecrets.secretDeclarations,
      projectDeclarations: mergedDeclarations,
      cwd: effectiveCwd,
      projectRoots,
      stage,
      principal: args.principal
    })
  const layeredPlain = scoped.resolveLayeredPlainEnvVarsWithSpecificity({
    globalEnvVars: globalSecrets.envVars,
    projectEnvVars: project.config?.envVars,
    scopedEnvVars: project.config?.scopedEnvVars,
    cwd: effectiveCwd,
    projectRoots
  })
  const baseResult: ResolvedProjectRuntimeContext = {
    ...EMPTY_CONTEXT,
    project,
    env: scoped.mergeLayeredPlainAndSecretEnv(layeredPlain, {
      resolvedEnv: {},
      resolvedSpecificity: {},
      suppressedSpecificity
    }).env,
    mcpServers: { ...project.config?.mcpServers },
    disabledSkills: { ...project.config?.disabledSkills },
    instructionsPath: project.config?.instructionsPath ?? null,
    primaryMemberRepoIds
  }
  if (effectiveProjectDeclarations.length === 0 && effectiveGlobalDeclarations.length === 0) {
    return baseResult
  }
  const settled = await resolveWithOptionalTimeout(
    scoped.resolveLayeredSecrets({
      projectId: project.id,
      projectDeclarations: effectiveProjectDeclarations,
      globalDeclarations: effectiveGlobalDeclarations,
      connectors: project.config?.secretConnectors,
      stage,
      cwd: effectiveCwd,
      projectRoots,
      resolveFn: args.resolveSecrets ?? ((p) => getHostProjectSecretBindingStore().resolveEnv(p))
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
  const { env } = scoped.mergeLayeredPlainAndSecretEnv(layeredPlain, {
    ...settled.value,
    suppressedSpecificity: { ...suppressedSpecificity, ...settled.value.suppressedSpecificity }
  })
  if (missingRequiredSecrets.length > 0 || failedRequiredSecrets.length > 0) {
    console.warn('[project-runtime-context] unresolved required secrets', {
      projectId: project.id,
      principal: args.principal.kind,
      missingRequiredSecrets,
      failedRequiredSecrets: failedRequiredSecrets.map((i) => i.name)
    })
  }
  return { ...baseResult, env, missingRequiredSecrets, failedRequiredSecrets }
}
