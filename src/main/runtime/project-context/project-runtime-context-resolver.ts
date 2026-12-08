import fs from 'node:fs/promises'
import path from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type { Project } from '../../../shared/project/project-types'
import type {
  ProjectMcpServerEntry,
  ProjectSecretDeclaration
} from '../../../shared/project/project-config-types'
import * as execHost from '../../../shared/execution-host/execution-host'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import {
  findVerifiedLinkedWorktreeForRoots,
  isPathEqualOrDescendant
} from '../../cli-vault/verified-git-worktree'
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
  globalSecrets?: {
    envVars: Record<string, string>
    secretDeclarations: ProjectSecretDeclaration[]
  }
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

async function resolveLocalCanonicalRoots(
  cwd: string | undefined,
  baseRoots: readonly string[]
): Promise<{ cwd: string | undefined; projectRoots: string[] }> {
  if (!cwd?.trim() || baseRoots.length === 0) {
    return { cwd, projectRoots: [...baseRoots] }
  }
  const canonicalCwd = await fs.realpath(cwd).catch(() => null)
  const resolvedRoots = await Promise.all(
    baseRoots.map((root) => fs.realpath(root).catch(() => null))
  )
  const canonicalBaseRoots = baseRoots.map((root, idx) => resolvedRoots[idx] ?? root)
  const existingCanonicalRoots = resolvedRoots.filter((r): r is string => Boolean(r))
  let linkedRoot: string | null = null
  if (canonicalCwd && existingCanonicalRoots.length > 0) {
    const ci = process.platform === 'win32' || process.platform === 'darwin'
    if (!existingCanonicalRoots.some((root) => isPathEqualOrDescendant(canonicalCwd, root, ci))) {
      linkedRoot =
        (await findVerifiedLinkedWorktreeForRoots(canonicalCwd, existingCanonicalRoots, ci))
          ?.worktreeRoot ?? null
    }
  }
  return {
    cwd: canonicalCwd ?? cwd,
    projectRoots: [...new Set([...canonicalBaseRoots, ...(linkedRoot ? [linkedRoot] : [])])]
  }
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
  const stage = args.stage ?? 'runtime'
  const primaryMemberRepoIds = project && store ? resolvePrimaryMemberRepoIds(store, project) : []
  const yamlRepoId = project && store ? (args.repoId ?? primaryMemberRepoIds[0]) : undefined
  const [yamlSecrets, globalSecrets] = await Promise.all([
    project && store ? readLocalOrcaYamlSecrets(store, yamlRepoId) : Promise.resolve([]),
    args.globalSecrets
      ? Promise.resolve(args.globalSecrets)
      : args.resolveSecrets
        ? Promise.resolve({ envVars: {}, secretDeclarations: [] })
        : scoped.readGlobalSecretsSafe()
  ])
  const mergedDeclarations = project
    ? mergeSecretDeclarations(project.config?.secretDeclarations, yamlSecrets)
    : []
  let effectiveCwd = args.cwd
  let projectRoots: string[] = []
  if (project && store) {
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
    if (targetHostId === execHost.LOCAL_EXECUTION_HOST_ID) {
      const local = await resolveLocalCanonicalRoots(effectiveCwd, baseRoots)
      effectiveCwd = local.cwd
      projectRoots = local.projectRoots
    } else {
      projectRoots = baseRoots
    }
  }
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
    projectEnvVars: project?.config?.envVars,
    scopedEnvVars: project?.config?.scopedEnvVars,
    cwd: effectiveCwd,
    projectRoots
  })
  const baseResult: ResolvedProjectRuntimeContext = {
    project,
    env: scoped.mergeLayeredPlainAndSecretEnv(layeredPlain, {
      resolvedEnv: {},
      resolvedSpecificity: {},
      suppressedSpecificity
    }).env,
    missingRequiredSecrets: [],
    failedRequiredSecrets: [],
    timedOut: false,
    mcpServers: { ...project?.config?.mcpServers },
    disabledSkills: { ...project?.config?.disabledSkills },
    instructionsPath: project?.config?.instructionsPath ?? null,
    primaryMemberRepoIds
  }
  if (effectiveProjectDeclarations.length === 0 && effectiveGlobalDeclarations.length === 0) {
    return baseResult
  }
  const settled = await resolveWithOptionalTimeout(
    scoped.resolveLayeredSecrets({
      projectId: project?.id ?? '',
      projectDeclarations: effectiveProjectDeclarations,
      globalDeclarations: effectiveGlobalDeclarations,
      connectors: project?.config?.secretConnectors,
      stage,
      cwd: effectiveCwd,
      projectRoots,
      resolveFn: args.resolveSecrets ?? ((p) => getHostProjectSecretBindingStore().resolveEnv(p))
    }),
    args.timeoutMs
  )
  if (settled.timedOut) {
    console.warn('[project-runtime-context] secret resolution timed out', {
      projectId: project?.id ?? null,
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
  return { ...baseResult, env, missingRequiredSecrets, failedRequiredSecrets }
}
