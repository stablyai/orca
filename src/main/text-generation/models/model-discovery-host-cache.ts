import { createHash } from 'node:crypto'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '../../../shared/concurrency/in-flight-promise-dedupe'
import { setBoundedScopeCacheEntry } from '../../../shared/native-chat/input/composer/native-chat-scope-cache'
import { PRIMARY_AGENT_DIR_ENV_BY_KIND } from '../../../shared/agent-launch/catalog/pi-agent-kind'
import { onAgentsRefreshedOnHost } from '../../preflight/agents-refreshed-on-host'
import type { CommitMessageModelDiscoveryLocalOptions } from './commit-message-model-discovery'
import { SOURCE_CONTROL_GENERATION_TIMEOUT_MS } from '../execution/source-control-generation-limits'
import type { DiscoverCommitMessageModelsResult } from '../source-control-text-generation-types'

// Pickers list these on open; Codex's listing starts an app-server. Each maps to the config-dir var
// that picks its login (mirrors prepareShellConfigDirEnv).
const ACCOUNT_DIR_VAR: Partial<Record<TuiAgent, string>> = {
  claude: 'CLAUDE_CONFIG_DIR',
  omp: PRIMARY_AGENT_DIR_ENV_BY_KIND.omp,
  grok: 'GROK_HOME',
  codex: 'CODEX_HOME',
  cursor: 'CURSOR_CONFIG_DIR'
}
const CLAUDE_ROUTING_ENV =
  /^(?:ANTHROPIC|CLAUDE|AWS|VERTEX|GOOGLE|CLOUD_ML)_|_(?:BASE_URL|ENDPOINT|API_KEY|AUTH_TOKEN|ACCESS_TOKEN)$/i
const CLAUDE_IGNORED_CACHE_ENV = new Set([
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDECODE',
  'AWS_SESSION_TOKEN',
  'AWS_SECURITY_TOKEN'
])
const TTL_MS = 10 * 60_000
const MAX_ENTRIES = 32

const cache = new Map<string, { result: DiscoverCommitMessageModelsResult; expiresAt: number }>()
// Share a probe for its whole timeout, not the dedupe's 30 s default.
const inFlight = new InFlightPromiseDedupe<DiscoverCommitMessageModelsResult>(
  SOURCE_CONTROL_GENERATION_TIMEOUT_MS + 5_000
)
let generation = 0

onAgentsRefreshedOnHost(() => {
  generation += 1
  cache.clear()
  inFlight.clear()
})

// Windows environment names ignore case; like Node's spawn, the lexicographically first spelling wins.
function accountDir(env: NodeJS.ProcessEnv | undefined, name: string): string | null {
  const key =
    process.platform === 'win32'
      ? Object.keys(env ?? {})
          .filter((entry) => entry.toUpperCase() === name)
          .sort()[0]
      : name
  return (key && env?.[key]) ?? null
}

function claudeRoutingEnvDigest(env: NodeJS.ProcessEnv | undefined): string | null {
  if (!env) {
    return null
  }
  const entries = Object.entries(env)
    .filter(([key, value]) => value !== undefined && CLAUDE_ROUTING_ENV.test(key))
    .map(
      ([key, value]) => [process.platform === 'win32' ? key.toUpperCase() : key, value!] as const
    )
    .filter(([key]) => !CLAUDE_IGNORED_CACHE_ENV.has(key.toUpperCase()))
    .sort(([left], [right]) => left.localeCompare(right))
  if (entries.length === 0) {
    return null
  }
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex')
}

export type ModelDiscoveryCacheInput = {
  agentId: TuiAgent
  agentCommandOverride: string | undefined
  env: NodeJS.ProcessEnv | undefined
  options: CommitMessageModelDiscoveryLocalOptions
}

/** Runs the probe; a probe-confirmed Claude, OMP, Grok, Codex or Cursor list is reused for 10 min. */
export function discoverModelsWithHostCache(
  input: ModelDiscoveryCacheInput,
  probe: () => Promise<DiscoverCommitMessageModelsResult>
): Promise<DiscoverCommitMessageModelsResult> {
  if (input.agentId === 'doubao') {
    // Concurrent listings contend for Doubao's account lock. A later read must reflect account switches.
    const key = createHash('sha256')
      .update(
        stableInFlightKey([input.agentId, input.agentCommandOverride, input.options, input.env])
      )
      .digest('hex')
    return inFlight.run(key, probe)
  }
  const accountDirVar = ACCOUNT_DIR_VAR[input.agentId]
  if (!accountDirVar) {
    return probe()
  }
  const { cwd, wslDistro } = input.options
  const effectiveEnv = input.env ?? (wslDistro ? undefined : process.env)
  // Not the whole env: the login-shell capture differs on every read (e.g. STARSHIP_SESSION_KEY).
  // Native probes spawn with useCwdForNative: false, so only WSL probes depend on cwd.
  const key = stableInFlightKey([
    input.agentId,
    input.agentCommandOverride ?? null,
    wslDistro ? { cwd: cwd ?? '', wslDistro } : null,
    // Why: a native probe without an env spawns with process.env; a WSL guest's env isn't ours to read.
    accountDir(effectiveEnv, accountDirVar),
    input.agentId === 'claude' ? claudeRoutingEnvDigest(effectiveEnv) : null
  ])
  const cached = cache.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return Promise.resolve(cached.result)
  }
  return inFlight.run(key, async () => {
    const startedIn = generation
    const result = await probe()
    // A refresh during the probe makes its answer stale.
    if (result.success && result.catalogOrigin === 'probe' && startedIn === generation) {
      setBoundedScopeCacheEntry(cache, key, { result, expiresAt: Date.now() + TTL_MS }, MAX_ENTRIES)
    }
    return result
  })
}
