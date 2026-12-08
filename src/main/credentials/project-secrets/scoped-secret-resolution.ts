import type {
  ProjectSecretConnectorsConfig,
  ProjectSecretDeclaration
} from '../../../shared/project/project-config-types'
import {
  GLOBAL_SECRETS_PROJECT_ID,
  matchSecretPathScopeSpecificity,
  normalizeSecretPathScope,
  scopedSecretBindingKey
} from '../../../shared/project/secrets/secret-scope-matching'
import type { ProjectSecretReadinessResult } from '../../../shared/project/secrets/project-secret-types'
import { getGlobalSecretsConfigStore } from './global-secrets-store'
import { getHostProjectSecretBindingStore } from './host-project-secret-binding-store'
import { isAllowedProjectSecretEnvName } from './project-runtime-secret-env'

export type ResolveBindingsFn = (args: {
  projectId: string
  declarations: readonly ProjectSecretDeclaration[]
  connectors?: ProjectSecretConnectorsConfig
  stage: 'build' | 'runtime'
}) => Promise<ProjectSecretReadinessResult>

export type LayeredPlainEnvResult = {
  env: Record<string, string>
  specificity: Record<string, number>
}

/**
 * Resolves layered plain env vars with per-key scope specificity (`-1` global, `0` project, `>0` folder).
 */
export function resolveLayeredPlainEnvVarsWithSpecificity(args: {
  globalEnvVars?: Record<string, string>
  projectEnvVars?: Record<string, string>
  scopedEnvVars?: Record<string, Record<string, string>>
  cwd?: string
  projectRoots?: readonly string[]
}): LayeredPlainEnvResult {
  const env: Record<string, string> = {}
  const specificity: Record<string, number> = {}
  const apply = (source: Record<string, string> | undefined, rank: number): void => {
    if (!source) {
      return
    }
    for (const [key, value] of Object.entries(source)) {
      if (isAllowedProjectSecretEnvName(key)) {
        env[key] = value
        specificity[key] = rank
      }
    }
  }
  apply(args.globalEnvVars, -1)
  apply(args.projectEnvVars, 0)

  if (args.scopedEnvVars && args.cwd) {
    const matched = Object.entries(args.scopedEnvVars)
      .map(([rawScope, vars]) => ({
        specificity: matchSecretPathScopeSpecificity(args.cwd, rawScope, args.projectRoots),
        vars
      }))
      .filter((item) => item.specificity > 0)
      .toSorted((a, b) => a.specificity - b.specificity)
    for (const item of matched) {
      apply(item.vars, item.specificity)
    }
  }
  return { env, specificity }
}

/**
 * Resolves layered plain env vars: Global -> Project -> matching Folder scopes (shallowest to deepest).
 */
export function resolveLayeredPlainEnvVars(args: {
  globalEnvVars?: Record<string, string>
  projectEnvVars?: Record<string, string>
  scopedEnvVars?: Record<string, Record<string, string>>
  cwd?: string
  projectRoots?: readonly string[]
}): Record<string, string> {
  return resolveLayeredPlainEnvVarsWithSpecificity(args).env
}

export function isSecretDeclarationActiveForStage(
  decl: ProjectSecretDeclaration,
  stage: 'build' | 'runtime'
): boolean {
  const declStage = decl.stage ?? 'runtime'
  return stage === 'build'
    ? declStage === 'build' || declStage === 'both'
    : declStage === 'runtime' || declStage === 'both'
}

/**
 * Merges layered plain env vars and layered secrets honoring Folder > Project > Global across both.
 * Within the same scope specificity, secret values override plain env vars.
 */
export function mergeLayeredPlainAndSecretEnv(
  plain: LayeredPlainEnvResult,
  secrets: {
    resolvedEnv: Record<string, string>
    resolvedSpecificity: Record<string, number>
    suppressedSpecificity?: Record<string, number>
  }
): { env: Record<string, string>; injectedSecretNames: string[] } {
  const env: Record<string, string> = { ...plain.env }
  if (secrets.suppressedSpecificity) {
    for (const [key, suppressedRank] of Object.entries(secrets.suppressedSpecificity)) {
      const plainRank = Object.hasOwn(plain.specificity, key) ? plain.specificity[key]! : -Infinity
      if (suppressedRank >= plainRank) {
        delete env[key]
      }
    }
  }
  const injectedSecretNames: string[] = []
  for (const [key, value] of Object.entries(secrets.resolvedEnv)) {
    if (!isAllowedProjectSecretEnvName(key)) {
      continue
    }
    const plainRank = Object.hasOwn(plain.specificity, key) ? plain.specificity[key]! : -Infinity
    const secretRank = Object.hasOwn(secrets.resolvedSpecificity, key)
      ? secrets.resolvedSpecificity[key]!
      : 0
    if (secretRank >= plainRank) {
      env[key] = value
      injectedSecretNames.push(key)
    }
  }
  return { env, injectedSecretNames }
}

export function selectMatchingScopedDeclarationsWithSpecificity(
  declarations: readonly ProjectSecretDeclaration[],
  cwd: string | undefined,
  projectRoots: readonly string[] = []
): { decl: ProjectSecretDeclaration; specificity: number }[] {
  return declarations
    .map((decl) => ({
      decl,
      specificity: matchSecretPathScopeSpecificity(cwd, decl.pathScope, projectRoots)
    }))
    .filter((item) => item.specificity >= 0)
    .toSorted((a, b) => a.specificity - b.specificity)
}

export type SecretPrincipalFilter =
  | { kind: 'user-terminal' }
  | { kind: 'agent' }
  | { kind: 'bot'; isOwnerTurn: boolean; secretGrants?: readonly string[] }

/** Selects the winning active declaration per name across Global/Project/Folder, then applies principal filtering. */
export function selectWinningLayeredDeclarationsForPrincipal(args: {
  globalDeclarations?: readonly ProjectSecretDeclaration[]
  projectDeclarations: readonly ProjectSecretDeclaration[]
  cwd?: string
  projectRoots?: readonly string[]
  stage: 'build' | 'runtime'
  principal: SecretPrincipalFilter
}): {
  effectiveGlobalDeclarations: ProjectSecretDeclaration[]
  effectiveProjectDeclarations: ProjectSecretDeclaration[]
  suppressedSpecificity: Record<string, number>
} {
  const winners = new Map<
    string,
    { source: 'global' | 'project'; decl: ProjectSecretDeclaration; specificity: number }
  >()
  for (const decl of args.globalDeclarations ?? []) {
    if (isSecretDeclarationActiveForStage(decl, args.stage)) {
      winners.set(decl.name, { source: 'global', decl, specificity: -1 })
    }
  }
  for (const item of selectMatchingScopedDeclarationsWithSpecificity(
    args.projectDeclarations,
    args.cwd,
    args.projectRoots
  )) {
    if (isSecretDeclarationActiveForStage(item.decl, args.stage)) {
      winners.set(item.decl.name, { source: 'project', ...item })
    }
  }

  const effectiveGlobalDeclarations: ProjectSecretDeclaration[] = []
  const effectiveProjectDeclarations: ProjectSecretDeclaration[] = []
  const suppressedSpecificity: Record<string, number> = {}
  const grants =
    args.principal.kind === 'bot' && args.principal.isOwnerTurn
      ? new Set((args.principal.secretGrants ?? []).map((n) => n.trim()).filter(Boolean))
      : null
  for (const [name, { source, decl, specificity }] of winners) {
    if (args.principal.kind === 'agent' && decl.agentExposure === 'sealed') {
      suppressedSpecificity[name] = specificity
      continue
    }
    const selected =
      args.principal.kind === 'bot'
        ? grants?.has(name)
          ? { ...decl, required: true }
          : null
        : decl
    if (selected) {
      ;(source === 'global' ? effectiveGlobalDeclarations : effectiveProjectDeclarations).push(
        selected
      )
    }
  }
  return { effectiveGlobalDeclarations, effectiveProjectDeclarations, suppressedSpecificity }
}

/**
 * Filters declarations to those matching `cwd` (project-wide + matching folder scopes), ordered from
 * lowest to highest specificity so deeper folders override shallower folders and project-wide secrets.
 */
export function selectMatchingScopedDeclarations(
  declarations: readonly ProjectSecretDeclaration[],
  cwd: string | undefined,
  projectRoots: readonly string[] = []
): ProjectSecretDeclaration[] {
  return selectMatchingScopedDeclarationsWithSpecificity(declarations, cwd, projectRoots).map(
    (item) => item.decl
  )
}

/**
 * Resolves global + project + matching folder secrets using `resolveFn`.
 * Folder-scoped declarations are looked up by `scopedSecretBindingKey(name, pathScope)` and mapped
 * back onto the real env var `name` in specificity order (`Folder > Project > Global`).
 */
export async function resolveLayeredSecrets(args: {
  projectId: string
  projectDeclarations: readonly ProjectSecretDeclaration[]
  globalDeclarations?: readonly ProjectSecretDeclaration[]
  connectors?: ProjectSecretConnectorsConfig
  stage: 'build' | 'runtime'
  cwd?: string
  projectRoots?: readonly string[]
  resolveFn?: ResolveBindingsFn
}): Promise<{
  resolvedEnv: Record<string, string>
  resolvedSpecificity: Record<string, number>
  suppressedSpecificity: Record<string, number>
  entries: ProjectSecretReadinessResult['entries']
}> {
  const resolveFn: ResolveBindingsFn =
    args.resolveFn ?? ((params) => getHostProjectSecretBindingStore().resolveEnv(params))
  const resolvedEnv: Record<string, string> = {}
  const resolvedSpecificity: Record<string, number> = {}
  const suppressedSpecificity: Record<string, number> = {}
  const entriesByName = new Map<string, ProjectSecretReadinessResult['entries'][number]>()

  // 1. Global secrets (lowest precedence)
  if (args.globalDeclarations && args.globalDeclarations.length > 0) {
    const globalRes = await resolveFn({
      projectId: GLOBAL_SECRETS_PROJECT_ID,
      declarations: args.globalDeclarations,
      stage: args.stage
    })
    for (const [key, value] of Object.entries(globalRes.resolvedEnv)) {
      if (isAllowedProjectSecretEnvName(key)) {
        resolvedEnv[key] = value
        resolvedSpecificity[key] = -1
      }
    }
    for (const entry of globalRes.entries) {
      entriesByName.set(entry.name, entry)
    }
  }

  // 2. Project-wide + matching folder-scoped secrets (ordered by specificity ascending)
  const matching = selectMatchingScopedDeclarationsWithSpecificity(
    args.projectDeclarations,
    args.cwd,
    args.projectRoots
  )
  if (matching.length === 0) {
    return {
      resolvedEnv,
      resolvedSpecificity,
      suppressedSpecificity,
      entries: [...entriesByName.values()]
    }
  }

  // Map each declaration to its storage binding key while preserving original env var name.
  const bindingMeta = new Map<string, { envName: string; specificity: number }>()
  const lookupDeclarations: ProjectSecretDeclaration[] = []
  for (const { decl, specificity } of matching) {
    const normalizedScope = normalizeSecretPathScope(decl.pathScope)
    const storageKey = scopedSecretBindingKey(decl.name, normalizedScope)
    bindingMeta.set(storageKey, { envName: decl.name, specificity })
    lookupDeclarations.push({ ...decl, name: storageKey })
  }

  const projectRes = await resolveFn({
    projectId: args.projectId,
    declarations: lookupDeclarations,
    connectors: args.connectors,
    stage: args.stage
  })
  const projectEntryByKey = new Map(projectRes.entries.map((entry) => [entry.name, entry]))

  // Apply values and readiness entries in specificity order so higher scopes shadow lower scopes.
  for (const lookupDecl of lookupDeclarations) {
    const meta = bindingMeta.get(lookupDecl.name)
    if (!meta) {
      continue
    }
    const val = projectRes.resolvedEnv[lookupDecl.name]
    const entry = projectEntryByKey.get(lookupDecl.name)
    if (val !== undefined && isAllowedProjectSecretEnvName(meta.envName)) {
      resolvedEnv[meta.envName] = val
      resolvedSpecificity[meta.envName] = meta.specificity
      delete suppressedSpecificity[meta.envName]
    } else if (entry || isSecretDeclarationActiveForStage(lookupDecl, args.stage)) {
      // An active higher-scope override shadows any inherited value even when it fails to resolve.
      delete resolvedEnv[meta.envName]
      delete resolvedSpecificity[meta.envName]
      suppressedSpecificity[meta.envName] = meta.specificity
    }
    if (entry) {
      entriesByName.set(meta.envName, { ...entry, name: meta.envName })
    }
  }

  return {
    resolvedEnv,
    resolvedSpecificity,
    suppressedSpecificity,
    entries: [...entriesByName.values()]
  }
}

/** Reads global secrets config safely (never throws if storage is not yet initialized). */
export async function readGlobalSecretsSafe(): Promise<{
  envVars: Record<string, string>
  secretDeclarations: ProjectSecretDeclaration[]
}> {
  try {
    const cfg = await getGlobalSecretsConfigStore().read()
    return { envVars: cfg.envVars, secretDeclarations: cfg.secretDeclarations }
  } catch {
    return { envVars: {}, secretDeclarations: [] }
  }
}
