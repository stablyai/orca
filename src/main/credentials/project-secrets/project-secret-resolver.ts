import { sharedSecretRun, type SecretRun } from './shared-secret-run'
import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import {
  isProtonPassReference,
  type HostProjectSecretBinding,
  type ProjectSecretCheckEntry,
  type ProjectSecretReadinessResult
} from '../../../shared/project/secrets/project-secret-types'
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
import { resolveProtonPassBatch, withholdProtonPassFields } from './proton-pass-secret-provider'

export type ProjectSecretResolverDeps = {
  readHostVaultSecret: (sealedRef: string) => Promise<string | null>
  readHostEnv?: (envVarName: string) => string | undefined
  awsFetchSecretString?: AwsSecretFetchFn
  onePasswordBatchRunner?: OnePasswordBatchRunner
  /** Optional host-owner allowlist of permitted external ref prefixes (defends against confused deputy). */
  allowedRefPrefixes?: {
    protonPass?: readonly string[]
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
 * Resolves built-in host vault, AWS Secrets Manager, 1Password CLI, Proton Pass CLI, and host env bindings locally. */
export class ProjectSecretResolver {
  private readonly cache = new Map<string, CacheEntry>()
  // Concurrent cold resolves of one key share a run so the user sees one 1Password/SSO prompt.
  private readonly inFlight = new Map<string, SecretRun>()
  private globalGeneration = 0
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
    protonPassEnabled?: () => boolean
    signal?: AbortSignal
    bindingGeneration?: string
    cacheSalt?: string
    fresh?: boolean
  }): Promise<ProjectSecretReadinessResult> {
    const stage = args.stage ?? 'runtime'
    const activeDeclarations = args.declarations.filter((decl) => {
      return stage === 'all' || decl.stage === 'both' || (decl.stage ?? 'runtime') === stage
    })
    const now = (this.deps.now ?? Date.now)()
    const bindingByName = new Map(args.bindings.map((b) => [b.name, b]))
    const hasProton = activeDeclarations.some(
      (d) => bindingByName.get(d.name)?.value.kind === 'proton-pass'
    )
    // Key by each secret's binding source (refs, never values) so a run over replaced bindings
    // can neither serve nor overwrite the result for their replacement.
    const sources = JSON.stringify(
      activeDeclarations.map((d) => [d.name, bindingByName.get(d.name)?.value ?? null])
    )
    const cacheKey = `${args.projectId}\u0000${stage}\u0000${args.cacheSalt ?? ''}\u0000${sources}`
    const startGeneration = args.bindingGeneration ?? this.generationFor(args.projectId)
    const enabled = () =>
      this.generationFor(args.projectId) === startGeneration && (args.protonPassEnabled?.() ?? true)
    const run = async (signal?: AbortSignal) => {
      const result = await this.resolveUncached(bindingByName, activeDeclarations, enabled, signal)
      // Never cache failures so recovering auth (e.g. `aws sso login` / `op signin`) works immediately,
      // and never re-seed the cache if `invalidate()` ran while this resolve was in flight.
      if (
        // A locked or revoked Proton Pass session must take effect on the next launch.
        !hasProton &&
        result.entries.every((entry) => entry.status === 'resolved') &&
        this.generationFor(args.projectId) === startGeneration
      ) {
        const expiresAt = now + (this.deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS)
        this.cache.set(cacheKey, { result, expiresAt })
      }
      return result
    }
    const cached = !args.fresh && this.cache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return copyResult(cached.result)
    }
    // A failed run reports each caller's required flags (bots force them on), so only callers
    // that agree on them may share one; the cache holds fully resolved results, where they agree.
    const runKey = `${cacheKey}\u0000${startGeneration}\u0000${activeDeclarations.map((d) => Number(d.required !== false)).join('')}`
    const signal = hasProton ? args.signal : undefined
    const result = copyResult(
      await (args.fresh ? run(signal) : sharedSecretRun(this.inFlight, runKey, run, signal))
    )
    if (hasProton && !enabled()) {
      withholdProtonPassFields(result)
    }
    return result
  }

  private async resolveUncached(
    bindingByName: ReadonlyMap<string, HostProjectSecretBinding>,
    activeDeclarations: readonly ProjectSecretDeclaration[],
    protonPassEnabled: () => boolean,
    signal?: AbortSignal
  ): Promise<ProjectSecretReadinessResult> {
    const entries: ProjectSecretCheckEntry[] = []
    const resolvedEnv: Record<string, string> = {}
    const awsQueries: { name: string; query: AwsSecretQuery; required: boolean }[] = []
    const protonQueries: { name: string; required: boolean; reference: string }[] = []
    const opQueries: (OnePasswordRefQuery & { required: boolean })[] = []

    for (const decl of activeDeclarations) {
      const required = decl.required !== false
      const binding = bindingByName.get(decl.name)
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
            error: error instanceof Error ? error.message : String(error)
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
        const { kind: _kind, ...query } = value
        awsQueries.push({ name: decl.name, required, query })
      } else if (value.kind === 'proton-pass') {
        const { reference } = value
        if (
          !isProtonPassReference(reference) ||
          !matchesAllowedPrefixes(reference, this.deps.allowedRefPrefixes?.protonPass)
        ) {
          entries.push({
            name: decl.name,
            required,
            status: 'ref-rejected',
            providerKind: value.kind,
            error: 'Invalid or disallowed Proton Pass reference'
          })
          continue
        }
        protonQueries.push({ name: decl.name, required, reference })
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
          name: decl.name,
          reference: value.reference,
          ...(value.account ? { account: value.account } : {})
        })
      }
    }

    const collectBatch = (
      providerKind: 'onepassword' | 'aws-secrets-manager' | 'proton-pass',
      items: readonly { name: string; required: boolean }[],
      batch: { resolved: Map<string, string>; errors: Map<string, string> }
    ): void => {
      for (const { name, required } of items) {
        const secret = batch.resolved.get(name)
        if (secret !== undefined) {
          resolvedEnv[name] = secret
          entries.push({ name, required, status: 'resolved', providerKind })
        } else {
          const provider = {
            onepassword: '1Password',
            'aws-secrets-manager': 'AWS Secrets Manager',
            'proton-pass': 'Proton Pass'
          }[providerKind]
          entries.push({
            name,
            required,
            status: 'resolution-failed',
            providerKind,
            error: batch.errors.get(name) ?? `${provider} resolution failed`
          })
        }
      }
    }
    if (awsQueries.length > 0) {
      collectBatch(
        'aws-secrets-manager',
        awsQueries,
        await resolveAwsSecretsBatch(awsQueries, this.deps.awsFetchSecretString)
      )
    }
    if (opQueries.length > 0) {
      const opRunner = this.deps.onePasswordBatchRunner ?? resolveOnePasswordBatch
      collectBatch(
        'onepassword',
        opQueries,
        await opRunner(opQueries.map(({ required: _required, ...query }) => query))
      )
    }
    if (protonQueries.length > 0) {
      const batch = await resolveProtonPassBatch(protonQueries, protonPassEnabled, signal)
      collectBatch('proton-pass', protonQueries, batch)
    }

    const ready = entries.every((entry) => entry.status === 'resolved' || !entry.required)
    return { ready, entries, resolvedEnv }
  }
}
