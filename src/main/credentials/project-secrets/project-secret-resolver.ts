import { dedupeInFlightRun } from '#shared/concurrency/in-flight-run-dedupe'
import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import type {
  HostProjectSecretBinding,
  ProjectSecretCheckEntry,
  ProjectSecretReadinessResult
} from '../../../shared/project/secrets/project-secret-types'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  resolveInfisicalBatch,
  type InfisicalHostContext,
  type InfisicalQuery
} from './infisical-secret-provider'
import { isDeletedProjectEnvKey } from './project-runtime-secret-env'
import {
  resolveAwsSecretsBatch,
  type AwsSecretFetchFn,
  type AwsSecretQuery
} from './aws-secrets-manager-provider'
import {
  resolveOnePasswordBatch,
  type OnePasswordBatchRunner,
  type OnePasswordRefQuery
} from './onepassword-secret-provider'

export type ProjectSecretResolverDeps = {
  readHostVaultSecret: (sealedRef: string) => Promise<string | null>
  readHostEnv?: (envVarName: string) => string | undefined
  awsFetchSecretString?: AwsSecretFetchFn
  onePasswordBatchRunner?: OnePasswordBatchRunner
  infisicalBatchRunner?: typeof resolveInfisicalBatch
  /** Optional host-owner allowlist of permitted external ref prefixes (defends against confused deputy). */
  allowedRefPrefixes?: {
    onepassword?: readonly string[]
    awsSecretsManager?: readonly string[]
  }
  /** Cache TTL in ms (default: 5 minutes) to prevent repeated biometric/STS prompts. */
  cacheTtlMs?: number
  now?: () => number
}

type CacheEntry = {
  result: ProjectSecretReadinessResult
  expiresAt: number
}
type InfisicalResolution = {
  host: InfisicalHostContext
  infisicalProjectId: string
  environment: string
  path: string
}

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000

function matchesAllowedPrefixes(
  value: string,
  allowedPrefixes: readonly string[] | undefined
): boolean {
  if (!allowedPrefixes || allowedPrefixes.length === 0) {
    return true
  }
  return allowedPrefixes.some((prefix) => value.startsWith(prefix))
}

function copyResult(result: ProjectSecretReadinessResult): ProjectSecretReadinessResult {
  return {
    ready: result.ready,
    entries: result.entries.map((entry) => ({ ...entry })),
    resolvedEnv: { ...result.resolvedEnv }
  }
}

/** Fail-closed host-side secret resolver for Project secret declarations.
 * Resolves built-in host vault, AWS Secrets Manager, 1Password CLI, and host env bindings locally. */
export class ProjectSecretResolver {
  private readonly cache = new Map<string, CacheEntry>()
  // Concurrent cold resolves of one key share a run so the user sees one 1Password/SSO prompt.
  private readonly inFlight = new Map<string, Promise<ProjectSecretReadinessResult>>()
  private globalGeneration = 0
  private infisicalGeneration = 0
  private infisicalHost?: InfisicalHostContext
  private readonly infisicalScopes = new Map<string, string>()
  private readonly projectGenerations = new Map<string, number>()

  constructor(private readonly deps: ProjectSecretResolverDeps) {}

  generationFor(projectId: string): string {
    return `${this.globalGeneration}:${this.projectGenerations.get(projectId) ?? 0}`
  }

  invalidate(projectId?: string): void {
    if (!projectId) {
      this.globalGeneration += 1
      this.projectGenerations.clear()
      this.cache.clear()
      this.inFlight.clear()
      return
    }
    this.projectGenerations.set(projectId, (this.projectGenerations.get(projectId) ?? 0) + 1)
    for (const map of [this.cache, this.inFlight]) {
      for (const key of map.keys()) {
        if (key.startsWith(`${projectId}\u0000`)) {
          map.delete(key)
        }
      }
    }
  }

  async resolve(args: {
    projectId: string
    declarations: readonly ProjectSecretDeclaration[]
    bindings: readonly HostProjectSecretBinding[]
    /** Execution stage filter: 'build' excludes runtime-only secrets so snapshots never bake them. */
    stage?: 'build' | 'runtime' | 'all'
    cacheSalt?: string
    infisical?: InfisicalResolution
    envToDelete?: readonly string[]
    fresh?: boolean
  }): Promise<ProjectSecretReadinessResult> {
    const stage = args.stage ?? 'runtime'
    const activeDeclarations = args.declarations.filter((decl) => {
      if (stage === 'all') {
        return true
      }
      const declStage = decl.stage ?? 'runtime'
      if (stage === 'build') {
        return declStage === 'build' || declStage === 'both'
      }
      return declStage === 'runtime' || declStage === 'both'
    })
    const now = (this.deps.now ?? Date.now)()
    const bindingByName = new Map(args.bindings.map((b) => [b.name, b]))
    const infisical = args.infisical
    if (infisical) {
      const { host } = infisical
      const previous = this.infisicalHost
      if (
        previous?.domain !== host.domain ||
        previous?.credentials.INFISICAL_TOKEN !== host.credentials.INFISICAL_TOKEN ||
        previous?.credentials.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN !==
          host.credentials.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN
      ) {
        this.infisicalHost = host
        this.infisicalGeneration += 1
        for (const projectId of this.infisicalScopes.keys()) {
          this.invalidate(projectId)
        }
        this.infisicalScopes.clear()
      }
    }
    const infisicalGeneration = this.infisicalGeneration
    // Key by each secret's binding source (refs, never values) so a run over replaced bindings
    // can neither serve nor overwrite the result for their replacement.
    const sources = JSON.stringify(
      activeDeclarations.map((d) => [d.name, bindingByName.get(d.name)?.value ?? null])
    )
    const infisicalScope = infisical
      ? JSON.stringify([
          infisicalGeneration,
          infisical.infisicalProjectId,
          infisical.environment,
          infisical.path
        ])
      : ''
    const previousScope = this.infisicalScopes.get(args.projectId)
    if (previousScope !== undefined && previousScope !== infisicalScope) {
      this.invalidate(args.projectId)
    }
    if (infisicalScope) {
      this.infisicalScopes.set(args.projectId, infisicalScope)
    } else {
      this.infisicalScopes.delete(args.projectId)
    }
    const cacheKey = `${args.projectId}\u0000${stage}\u0000${args.cacheSalt ?? ''}\u0000${infisicalScope}\u0000${sources}`
    const startGeneration = this.generationFor(args.projectId)
    const run = async (): Promise<ProjectSecretReadinessResult> => {
      const result = await this.resolveUncached(
        bindingByName,
        activeDeclarations,
        infisical,
        args.envToDelete ?? []
      )
      // Never cache failures so recovering auth (e.g. `aws sso login` / `op signin`) works immediately,
      // and never re-seed the cache if `invalidate()` ran while this resolve was in flight.
      if (
        result.entries.every((entry) => entry.status === 'resolved') &&
        this.generationFor(args.projectId) === startGeneration &&
        (!infisical || this.infisicalGeneration === infisicalGeneration)
      ) {
        this.cache.set(cacheKey, {
          result,
          expiresAt: now + (this.deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS)
        })
      }
      return result
    }
    if (args.fresh) {
      return copyResult(await run())
    }
    const cached = this.cache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return copyResult(cached.result)
    }
    // A failed run reports each caller's required flags (bots force them on), so only callers
    // that agree on them may share one; the cache holds fully resolved results, where they agree.
    const runKey = `${cacheKey}\u0000${activeDeclarations.map((d) => Number(d.required !== false)).join('')}`
    return copyResult(await dedupeInFlightRun(this.inFlight, runKey, run))
  }

  private async resolveUncached(
    bindingByName: ReadonlyMap<string, HostProjectSecretBinding>,
    activeDeclarations: readonly ProjectSecretDeclaration[],
    infisical: InfisicalResolution | undefined,
    envToDelete: readonly string[]
  ): Promise<ProjectSecretReadinessResult> {
    const entries: ProjectSecretCheckEntry[] = []
    const resolvedEnv: Record<string, string> = {}
    const awsQueries: { name: string; query: AwsSecretQuery; required: boolean }[] = []
    const opQueries: { query: OnePasswordRefQuery; required: boolean }[] = []
    const infisicalQueries: { query: InfisicalQuery; required: boolean }[] = []

    for (const decl of activeDeclarations) {
      const required = decl.required !== false
      const binding = bindingByName.get(decl.name)
      if (
        isDeletedProjectEnvKey(decl.name, envToDelete) ||
        (binding?.value.kind === 'host-env' &&
          isDeletedProjectEnvKey(binding.value.envVarName, envToDelete))
      ) {
        entries.push({
          name: decl.name,
          required,
          status: 'ref-rejected',
          providerKind: binding?.value.kind,
          error: 'Infisical host credentials cannot be used as project variables'
        })
        continue
      }
      if (!binding) {
        entries.push({
          name: decl.name,
          required,
          status: 'missing-binding',
          error: `No secret binding configured on this host for "${decl.name}"`
        })
        continue
      }

      const { value } = binding
      if (value.kind === 'host-vault') {
        try {
          const secret = await this.deps.readHostVaultSecret(value.sealedRef)
          if (secret === null) {
            entries.push({
              name: decl.name,
              required,
              status: 'resolution-failed',
              providerKind: value.kind,
              error: `Host vault entry missing for "${decl.name}"`
            })
          } else {
            resolvedEnv[decl.name] = secret
            entries.push({
              name: decl.name,
              required,
              status: 'resolved',
              providerKind: value.kind
            })
          }
        } catch (error) {
          entries.push({
            name: decl.name,
            required,
            status: 'resolution-failed',
            providerKind: value.kind,
            error: errorMessage(error)
          })
        }
      } else if (value.kind === 'host-env') {
        const readEnv = this.deps.readHostEnv ?? ((envName) => process.env[envName])
        const envValue = readEnv(value.envVarName)
        if (envValue === undefined) {
          entries.push({
            name: decl.name,
            required,
            status: 'resolution-failed',
            providerKind: value.kind,
            error: `Host environment variable "$${value.envVarName}" is not set`
          })
        } else {
          resolvedEnv[decl.name] = envValue
          entries.push({ name: decl.name, required, status: 'resolved', providerKind: value.kind })
        }
      } else if (value.kind === 'aws-secrets-manager') {
        if (
          !matchesAllowedPrefixes(value.secretId, this.deps.allowedRefPrefixes?.awsSecretsManager)
        ) {
          entries.push({
            name: decl.name,
            required,
            status: 'ref-rejected',
            providerKind: value.kind,
            error: `AWS secret "${value.secretId}" is not permitted by this host's allowlist`
          })
          continue
        }
        awsQueries.push({
          name: decl.name,
          required,
          query: {
            secretId: value.secretId,
            ...(value.jsonKey ? { jsonKey: value.jsonKey } : {}),
            ...(value.region ? { region: value.region } : {}),
            ...(value.profile ? { profile: value.profile } : {})
          }
        })
      } else if (value.kind === 'infisical') {
        if (!infisical) {
          entries.push({
            name: decl.name,
            required,
            status: 'missing-binding',
            providerKind: value.kind
          })
          continue
        }
        infisicalQueries.push({
          required,
          query: {
            name: decl.name,
            infisicalProjectId: infisical.infisicalProjectId,
            environment: value.environment ?? infisical.environment,
            path: value.path ?? infisical.path,
            secretKey: value.secretKey
          }
        })
      } else if (value.kind === 'onepassword') {
        if (!matchesAllowedPrefixes(value.reference, this.deps.allowedRefPrefixes?.onepassword)) {
          entries.push({
            name: decl.name,
            required,
            status: 'ref-rejected',
            providerKind: value.kind,
            error: `1Password ref "${value.reference}" is not permitted by this host's allowlist`
          })
          continue
        }
        opQueries.push({
          required,
          query: {
            name: decl.name,
            reference: value.reference,
            ...(value.account ? { account: value.account } : {})
          }
        })
      }
    }

    if (awsQueries.length > 0) {
      const awsResult = await resolveAwsSecretsBatch(awsQueries, this.deps.awsFetchSecretString)
      for (const item of awsQueries) {
        const secret = awsResult.resolved.get(item.name)
        if (secret !== undefined) {
          resolvedEnv[item.name] = secret
          entries.push({
            name: item.name,
            required: item.required,
            status: 'resolved',
            providerKind: 'aws-secrets-manager'
          })
        } else {
          entries.push({
            name: item.name,
            required: item.required,
            status: 'resolution-failed',
            providerKind: 'aws-secrets-manager',
            error: awsResult.errors.get(item.name) ?? 'AWS Secrets Manager resolution failed'
          })
        }
      }
    }

    if (opQueries.length > 0) {
      const opRunner = this.deps.onePasswordBatchRunner ?? resolveOnePasswordBatch
      const opResult = await opRunner(opQueries.map((item) => item.query))
      for (const item of opQueries) {
        const secret = opResult.resolved.get(item.query.name)
        if (secret !== undefined) {
          resolvedEnv[item.query.name] = secret
          entries.push({
            name: item.query.name,
            required: item.required,
            status: 'resolved',
            providerKind: 'onepassword'
          })
        } else {
          entries.push({
            name: item.query.name,
            required: item.required,
            status: 'resolution-failed',
            providerKind: 'onepassword',
            error: opResult.errors.get(item.query.name) ?? '1Password resolution failed'
          })
        }
      }
    }

    if (infisical && infisicalQueries.length) {
      const batch = await (this.deps.infisicalBatchRunner ?? resolveInfisicalBatch)(
        infisicalQueries.map(({ query }) => query),
        infisical.host
      ).catch(() => undefined)
      for (const {
        query: { name },
        required
      } of infisicalQueries) {
        const secret = batch?.resolved.get(name)
        if (secret !== undefined) {
          resolvedEnv[name] = secret
          entries.push({ name, required, status: 'resolved', providerKind: 'infisical' })
        } else {
          entries.push({
            name,
            required,
            status: 'resolution-failed',
            providerKind: 'infisical',
            error: batch?.errors.get(name) ?? 'Infisical resolution failed'
          })
        }
      }
    }

    const ready = entries.every((entry) => entry.status === 'resolved' || !entry.required)
    return { ready, entries, resolvedEnv }
  }
}
