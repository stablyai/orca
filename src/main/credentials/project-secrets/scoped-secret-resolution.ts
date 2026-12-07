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
  const out: Record<string, string> = {}
  const apply = (source: Record<string, string> | undefined): void => {
    if (!source) {
      return
    }
    for (const [key, value] of Object.entries(source)) {
      if (isAllowedProjectSecretEnvName(key)) {
        out[key] = value
      }
    }
  }
  apply(args.globalEnvVars)
  apply(args.projectEnvVars)

  if (args.scopedEnvVars && args.cwd) {
    const matched = Object.entries(args.scopedEnvVars)
      .map(([rawScope, vars]) => ({
        specificity: matchSecretPathScopeSpecificity(args.cwd, rawScope, args.projectRoots),
        vars
      }))
      .filter((item) => item.specificity > 0)
      .toSorted((a, b) => a.specificity - b.specificity)
    for (const item of matched) {
      apply(item.vars)
    }
  }
  return out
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
  return declarations
    .map((decl) => ({
      decl,
      specificity: matchSecretPathScopeSpecificity(cwd, decl.pathScope, projectRoots)
    }))
    .filter((item) => item.specificity >= 0)
    .toSorted((a, b) => a.specificity - b.specificity)
    .map((item) => item.decl)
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
  entries: ProjectSecretReadinessResult['entries']
}> {
  const resolveFn: ResolveBindingsFn =
    args.resolveFn ?? ((params) => getHostProjectSecretBindingStore().resolveEnv(params))
  const resolvedEnv: Record<string, string> = {}
  const entries: ProjectSecretReadinessResult['entries'] = []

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
      }
    }
    entries.push(...globalRes.entries)
  }

  // 2. Project-wide + matching folder-scoped secrets (ordered by specificity ascending)
  const matching = selectMatchingScopedDeclarations(
    args.projectDeclarations,
    args.cwd,
    args.projectRoots
  )
  if (matching.length === 0) {
    return { resolvedEnv, entries }
  }

  // Map each declaration to its storage binding key while preserving original env var name.
  const bindingKeyToEnvName = new Map<string, string>()
  const lookupDeclarations: ProjectSecretDeclaration[] = []
  for (const decl of matching) {
    const normalizedScope = normalizeSecretPathScope(decl.pathScope)
    const storageKey = scopedSecretBindingKey(decl.name, normalizedScope)
    bindingKeyToEnvName.set(storageKey, decl.name)
    lookupDeclarations.push({ ...decl, name: storageKey })
  }

  const projectRes = await resolveFn({
    projectId: args.projectId,
    declarations: lookupDeclarations,
    connectors: args.connectors,
    stage: args.stage
  })

  // Apply in specificity order so deeper folder overrides shallower folder / project-wide.
  for (const lookupDecl of lookupDeclarations) {
    const val = projectRes.resolvedEnv[lookupDecl.name]
    const envName = bindingKeyToEnvName.get(lookupDecl.name)
    if (val !== undefined && envName && isAllowedProjectSecretEnvName(envName)) {
      resolvedEnv[envName] = val
    }
  }
  for (const entry of projectRes.entries) {
    const envName = bindingKeyToEnvName.get(entry.name) ?? entry.name
    entries.push({ ...entry, name: envName })
  }

  return { resolvedEnv, entries }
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
