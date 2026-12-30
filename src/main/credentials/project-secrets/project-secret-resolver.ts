import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { PromiseSettlementWaiters } from '#shared/concurrency/promise-settlement-waiters'
import type { ProjectSecretDeclaration } from '../../../shared/project/project-config-types'
import type {
  HostProjectSecretBinding,
  ProjectSecretCheckEntry,
  ProjectSecretReadinessResult
} from '../../../shared/project/secrets/project-secret-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { readBitwardenPassword } from './bitwarden-secret-provider'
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

type BitwardenQuery = { name: string; required: boolean; itemId: string; sealedRef: string }
type SecretRun = (signal?: AbortSignal) => Promise<ProjectSecretReadinessResult>

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000
const BITWARDEN_CONCURRENCY = 2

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
 * Resolves built-in host vault, AWS Secrets Manager, 1Password, Bitwarden and host env bindings locally. */
export class ProjectSecretResolver {
  private readonly cache = new Map<string, CacheEntry>()
  // Overlap independent reads within the launch deadline, but bound CLI processes across launches.
  private readonly bitwardenSlots = new PrioritySemaphore(BITWARDEN_CONCURRENCY)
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
    cacheSalt?: string
    fresh?: boolean
    signal?: AbortSignal
  }): Promise<ProjectSecretReadinessResult> {
    throwIfSignalAborted(args.signal)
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
    // Recheck bw after lock or rotation, without repeating other providers' biometric prompts.
    const usesBitwarden = (d: ProjectSecretDeclaration): boolean =>
      bindingByName.get(d.name)?.value.kind === 'bitwarden'
    const bitwarden = activeDeclarations.filter(usesBitwarden)
    if (bitwarden.length > 0 && bitwarden.length < activeDeclarations.length) {
      const [others, current] = await Promise.all([
        this.resolve({
          ...args,
          declarations: activeDeclarations.filter((d) => !usesBitwarden(d))
        }),
        this.resolve({ ...args, declarations: bitwarden })
      ])
      return {
        ready: others.ready && current.ready,
        entries: [...others.entries, ...current.entries],
        resolvedEnv: { ...others.resolvedEnv, ...current.resolvedEnv }
      }
    }
    // Key by each secret's binding source (refs, never values) so a run over replaced bindings
    // can neither serve nor overwrite the result for their replacement.
    const sources = JSON.stringify(
      activeDeclarations.map((d) => [d.name, bindingByName.get(d.name)?.value ?? null])
    )
    const cacheKey = `${args.projectId}\u0000${stage}\u0000${args.cacheSalt ?? ''}\u0000${sources}`
    const startGeneration = this.generationFor(args.projectId)
    const run: SecretRun = async (signal) => {
      const result = await this.resolveUncached(bindingByName, activeDeclarations, signal)
      // Never cache failures so recovering auth (e.g. `aws sso login` / `op signin`) works immediately,
      // and never re-seed the cache if `invalidate()` ran while this resolve was in flight.
      if (
        bitwarden.length === 0 &&
        result.entries.every((entry) => entry.status === 'resolved') &&
        this.generationFor(args.projectId) === startGeneration
      ) {
        this.cache.set(cacheKey, {
          result,
          expiresAt: now + (this.deps.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS)
        })
      }
      return result
    }
    if (args.fresh) {
      return copyResult(await run(args.signal))
    }
    const cached = this.cache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return copyResult(cached.result)
    }
    // A failed run reports each caller's required flags (bots force them on), so only callers
    // that agree on them may share one; the cache holds fully resolved results, where they agree.
    const runKey = `${cacheKey}\u0000${activeDeclarations.map((d) => Number(d.required !== false)).join('')}`
    const join = this.inFlight.get(runKey) ?? this.startSharedRun(runKey, run)
    return copyResult(await join(bitwarden.length > 0 ? args.signal : undefined))
  }

  private startSharedRun(key: string, run: SecretRun): SecretRun {
    const controller = new AbortController()
    const clear = (): void => {
      if (this.inFlight.get(key) === join) {
        this.inFlight.delete(key)
      }
    }
    const waiters = new PromiseSettlementWaiters(run(controller.signal), clear)
    const join: SecretRun = (signal) =>
      waiters.wait({
        signal,
        onAbandon: () => {
          // Another launch or readiness check may still need the same reads.
          if (waiters.waiterCount === 0) {
            clear()
            controller.abort()
          }
        }
      })
    this.inFlight.set(key, join)
    return join
  }

  private async readBitwarden(
    { itemId, sealedRef }: BitwardenQuery,
    signal?: AbortSignal
  ): ReturnType<typeof readBitwardenPassword> {
    const release = await this.bitwardenSlots.acquire(0, signal)
    try {
      throwIfSignalAborted(signal)
      const sessionKey = await waitForPromiseWithSignal(
        this.deps.readHostVaultSecret(sealedRef).catch(() => null),
        signal
      )
      return await readBitwardenPassword(itemId, sessionKey, signal)
    } finally {
      release()
    }
  }

  private async resolveUncached(
    bindingByName: ReadonlyMap<string, HostProjectSecretBinding>,
    activeDeclarations: readonly ProjectSecretDeclaration[],
    signal?: AbortSignal
  ): Promise<ProjectSecretReadinessResult> {
    const entries: ProjectSecretCheckEntry[] = []
    const resolvedEnv: Record<string, string> = {}
    const awsQueries: { name: string; query: AwsSecretQuery; required: boolean }[] = []
    const opQueries: { query: OnePasswordRefQuery; required: boolean }[] = []
    const bwQueries: BitwardenQuery[] = []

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
            error: errorMessage(error)
          })
        }
      } else if (value.kind === 'bitwarden') {
        bwQueries.push({
          name: decl.name,
          required,
          itemId: value.itemId,
          sealedRef: value.sealedRef
        })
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

    if (bwQueries.length > 0) {
      const results = await mapWithConcurrency(bwQueries, BITWARDEN_CONCURRENCY, (query) =>
        this.readBitwarden(query, signal)
      )
      for (const [index, { name, required }] of bwQueries.entries()) {
        const result = results[index]
        if ('error' in result) {
          entries.push({
            name,
            required,
            status: 'resolution-failed',
            providerKind: 'bitwarden',
            error: result.error
          })
        } else {
          resolvedEnv[name] = result.password
          entries.push({ name, required, status: 'resolved', providerKind: 'bitwarden' })
        }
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

    const ready = entries.every((entry) => entry.status === 'resolved' || !entry.required)
    return { ready, entries, resolvedEnv }
  }
}
