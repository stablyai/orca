// Resolve bound credentials into child environments only; never mutate process-wide auth or log tokens.
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import {
  createGhLogicalLifetime,
  type GhCaptureLifetimeHooks
} from '../../git/command-runner/hosted-cli/gh-capture-lifetime'
import { addWslEnvKeys } from '../../../shared/shell/wsl/wsl-env'
import {
  ghTokenEnvVarForHost,
  normalizeGhAccountBinding,
  type GhAccountBinding
} from '../../../shared/github/accounts/account-binding'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  createGhMultiAccountUnsupportedError,
  getGhExecutionHostKey,
  getGhMultiAccountCapability,
  normalizeGhCapabilityTarget,
  type GhCapabilityTarget
} from './gh-capability-state'

const TOKEN_RESOLVE_TIMEOUT_MS = 10_000
const POSITIVE_TTL_MS = 5 * 60_000
const NEGATIVE_TTL_MS = 30_000
const CACHE_MAX_ENTRIES = 128

const AMBIENT_GH_ENV_KEYS = [
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'GH_HOST',
  'GH_REPO'
] as const
const AMBIENT_GH_ENV_KEY_SET: ReadonlySet<string> = new Set(AMBIENT_GH_ENV_KEYS)

type TokenCacheEntry =
  | { kind: 'positive'; token: string; expiresAt: number }
  | { kind: 'negative'; expiresAt: number }

const tokenCache = new Map<string, TokenCacheEntry>()
type TokenProbe = {
  result: Promise<string>
  lifetime: ReturnType<typeof createGhLogicalLifetime>
}
const tokenProbes = new Map<string, TokenProbe>()

function tokenCacheKey(binding: GhAccountBinding, target: GhCapabilityTarget): string {
  return `${getGhExecutionHostKey(target)}\0${binding.host}\0${binding.user}`
}

function isTransientTokenResolveFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const code = 'code' in error ? error.code : undefined
  if (code === 'ETIMEDOUT' || code === 'EAGAIN' || code === 'EBUSY' || code === 'ENOENT') {
    return true
  }
  const message = errorMessage(error)
  const stderr = 'stderr' in error ? String(error.stderr ?? '') : ''
  const text = `${message}\n${stderr}`.toLowerCase()
  return (
    text.includes('etimedout') ||
    text.includes('timed out') ||
    text.includes('timeout') ||
    text.includes('eagain') ||
    text.includes('enoent') ||
    text.includes('command not found') ||
    /(?:^|\s)gh:\s+not found(?:\s|$)/.test(text)
  )
}

function stderrFromUnknown(error: unknown): string {
  if (error && typeof error === 'object' && 'stderr' in error) {
    return String(error.stderr ?? '')
  }
  return error instanceof Error ? error.message : String(error ?? '')
}

function pruneTokenCache(now: number): void {
  for (const [key, entry] of tokenCache) {
    if (entry.expiresAt <= now) {
      tokenCache.delete(key)
    }
  }
  while (tokenCache.size > CACHE_MAX_ENTRIES) {
    const oldest = tokenCache.keys().next().value
    if (oldest === undefined) {
      return
    }
    tokenCache.delete(oldest)
  }
}

export function createGhBoundAccountUnavailableError(
  binding: GhAccountBinding
): Error & { code: 'gh_bound_account_unavailable'; stderr: string } {
  const message = `Bound GitHub account ${binding.user}@${binding.host} is unavailable on this runtime.`
  return Object.assign(new Error(message), {
    code: 'gh_bound_account_unavailable' as const,
    stderr: message
  })
}

export function createGhBoundAccountHostMismatchError(
  binding: GhAccountBinding,
  host: string | undefined
): Error & { code: 'gh_bound_account_host_mismatch'; stderr: string } {
  const message = host
    ? `Bound GitHub account host ${binding.host} does not match request host ${host}.`
    : `Bound GitHub account ${binding.user}@${binding.host} requires an explicit matching host.`
  return Object.assign(new Error(message), {
    code: 'gh_bound_account_host_mismatch' as const,
    stderr: message
  })
}

/** Resolves a short-lived token for `binding`, cached 5 min positive / 30 s negative per execution host. */
export async function resolveGhAccountToken(
  bindingInput: GhAccountBinding,
  target: GhCapabilityTarget = {},
  nowMs = Date.now(),
  hooks?: GhCaptureLifetimeHooks
): Promise<string> {
  const binding = normalizeGhAccountBinding(bindingInput)
  if (!binding) {
    throw createGhBoundAccountUnavailableError({ host: '?', user: '?' })
  }

  const normalizedTarget = normalizeGhCapabilityTarget(target)
  const capability = await getGhMultiAccountCapability(normalizedTarget, nowMs, hooks)
  if (capability === 'unsupported') {
    throw createGhMultiAccountUnsupportedError()
  }
  if (capability === 'unknown') {
    throw createGhBoundAccountUnavailableError(binding)
  }

  pruneTokenCache(nowMs)
  const key = tokenCacheKey(binding, normalizedTarget)
  const cached = tokenCache.get(key)
  if (cached && cached.expiresAt > nowMs) {
    if (cached.kind === 'positive') {
      return cached.token
    }
    throw createGhBoundAccountUnavailableError(binding)
  }

  // A cold read still uses its own cwd for relative gh configuration and executable lookup.
  const probeKey = `${normalizedTarget.cwd ?? ''}\0${key}`
  const inFlight = tokenProbes.get(probeKey)
  if (inFlight) {
    hooks?.onTerminationPending(inFlight.lifetime.terminated)
    return inFlight.result
  }
  const lifetime = createGhLogicalLifetime()
  hooks?.onTerminationPending(lifetime.terminated)
  const publish = (entry: TokenCacheEntry): void => {
    if (tokenProbes.get(probeKey) === probe) {
      tokenCache.set(key, entry)
      pruneTokenCache(nowMs)
    }
  }
  const probe: TokenProbe = {
    lifetime,
    result: Promise.resolve()
      .then(() => readGhAccountToken(binding, normalizedTarget, nowMs, lifetime.hooks, publish))
      .finally(() => {
        lifetime.seal()
        if (tokenProbes.get(probeKey) === probe) {
          tokenProbes.delete(probeKey)
        }
      })
  }
  tokenProbes.set(probeKey, probe)
  return probe.result
}

async function readGhAccountToken(
  binding: GhAccountBinding,
  target: GhCapabilityTarget,
  nowMs: number,
  hooks: GhCaptureLifetimeHooks,
  publish: (entry: TokenCacheEntry) => void
): Promise<string> {
  try {
    const resolveEnv = stripAmbientGhTokenEnv(process.env)
    resolveEnv.GH_PROMPT_DISABLED = resolveEnv.GH_PROMPT_DISABLED ?? '1'
    // Auth commands bypass binding, preventing recursion through the bounded runner.
    const { stdout } = await ghExecFileAsync(
      ['auth', 'token', '--user', binding.user, '--hostname', binding.host],
      {
        cwd: target.cwd,
        wslDistro: target.wslDistro,
        timeout: TOKEN_RESOLVE_TIMEOUT_MS,
        env: resolveEnv
      },
      hooks
    )
    const token = stdout.replace(/\r?\n/g, '').trim()
    if (!token) {
      // Cache stable empty-token misses to avoid hammering the keyring.
      publish({ kind: 'negative', expiresAt: nowMs + NEGATIVE_TTL_MS })
      throw createGhBoundAccountUnavailableError(binding)
    }
    publish({ kind: 'positive', token, expiresAt: nowMs + POSITIVE_TTL_MS })
    return token
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'gh_bound_account_unavailable' ||
        error.code === 'gh_multi_account_unsupported')
    ) {
      throw error
    }
    const unavailable = createGhBoundAccountUnavailableError(binding)
    if (
      error &&
      typeof error === 'object' &&
      'outputTruncated' in error &&
      typeof error.outputTruncated === 'boolean'
    ) {
      Object.assign(unavailable, { outputTruncated: error.outputTruncated })
    }
    const stderr = stderrFromUnknown(error)
    if (stderr) {
      unavailable.stderr = stderr
    }
    // Transient spawn and timeout failures must remain retryable.
    if (!isTransientTokenResolveFailure(error)) {
      publish({ kind: 'negative', expiresAt: nowMs + NEGATIVE_TTL_MS })
    }
    throw unavailable
  }
}

/** Drops ambient GH_TOKEN/GH_HOST/GH_REPO (including Windows case variants) so a bound call cannot inherit the globally active login. */
export function stripAmbientGhTokenEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env }
  for (const key of Object.keys(next)) {
    if (AMBIENT_GH_ENV_KEY_SET.has(key.toUpperCase())) {
      delete next[key]
    }
  }
  return next
}

/** Builds the gh child env with the bound token, registering it in WSLENV when the child runs under wsl.exe. */
export function buildBoundGhChildEnv(args: {
  baseEnv?: NodeJS.ProcessEnv
  binding: GhAccountBinding
  token: string
  /** When true, register token + GH_PROMPT_DISABLED in WSLENV for wsl.exe. */
  forWsl?: boolean
}): NodeJS.ProcessEnv {
  const binding = normalizeGhAccountBinding(args.binding)
  if (!binding) {
    throw createGhBoundAccountUnavailableError({ host: '?', user: '?' })
  }
  const tokenVar = ghTokenEnvVarForHost(binding.host)
  const env = stripAmbientGhTokenEnv(args.baseEnv ?? process.env)
  let promptDisabled = env.GH_PROMPT_DISABLED
  for (const key of Object.keys(env)) {
    if (key !== 'GH_PROMPT_DISABLED' && key.toUpperCase() === 'GH_PROMPT_DISABLED') {
      promptDisabled ??= env[key]
      delete env[key]
    }
  }
  env.GH_PROMPT_DISABLED = promptDisabled ?? '1'
  env[tokenVar] = args.token
  if (args.forWsl) {
    addWslEnvKeys(env, [tokenVar, 'GH_PROMPT_DISABLED'])
  }
  return env
}

/** Drops cached tokens for one binding across every execution host; clears the whole cache when omitted. */
export function invalidateGhAccountTokenCache(binding?: GhAccountBinding | null): void {
  const normalized = binding ? normalizeGhAccountBinding(binding) : null
  if (!normalized) {
    tokenCache.clear()
    tokenProbes.clear()
    return
  }
  const suffix = `\0${normalized.host}\0${normalized.user}`
  for (const entries of [tokenCache, tokenProbes]) {
    for (const key of entries.keys()) {
      if (key.endsWith(suffix)) {
        entries.delete(key)
      }
    }
  }
}
