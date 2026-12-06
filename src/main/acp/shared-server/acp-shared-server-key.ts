// Deterministic launch identity for a shared ACP server: chats share a process only when binary,
// version/mtime generation, launch flags, auth/account selection, and shared environment match.
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, posix, win32 } from 'node:path'
import {
  CALLER_IDENTITY_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { withLoopbackNoProxy } from '../../mcp-servers/session-mcp-tools'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type {
  AcpSharedServerArgsResolver,
  AcpSharedServerRetireScope
} from '../launch/acp-launch-contract'
import type {
  AcpSharedServerConfig,
  AcpSharedServerOpenInput,
  SpawnAcpSharedServerProcess
} from './acp-shared-server-types'

import { resolveRelativeSharedServerArgs } from './acp-shared-server-temp'
import { isAntigravityIsolatedProfileHomePath } from '../../antigravity/antigravity-isolated-profile'

export { AcpSharedServerIdleTimers, withSharedServerTempDirectory } from './acp-shared-server-temp'

const PER_CHAT_ENV_KEYS: readonly string[] = [
  ...CALLER_IDENTITY_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
]

export type AcpSharedServerSpec = {
  key: string
  launch: ProviderProcessLaunch
  accountKey?: string
  loginRevision?: number
  isolatedProfile?: boolean
}

function geminiDirFromArgs(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    const value = /^--?gemini[-_]dir$/.test(arg)
      ? args[i + 1]
      : /^--?gemini[-_]dir=(.+)$/.exec(arg)?.[1]
    if (value) {
      return value
    }
  }
  return undefined
}

export function isLaunchIsolatedProfile(
  launch: Pick<ProviderProcessLaunch, 'args'>,
  explicit?: boolean
): boolean {
  if (explicit !== undefined) {
    return explicit
  }
  const dir = geminiDirFromArgs(launch.args)
  return dir !== undefined && isAntigravityIsolatedProfileHomePath(dir)
}

/** Stats only the executable binary (and any absolute prefix-arg scripts), never directories like --gemini-dir. */
async function binaryGeneration(
  command: string,
  prefixArgs: readonly string[],
  version: string | undefined
): Promise<unknown[]> {
  const candidates = [command, ...prefixArgs].filter((part) => isAbsolute(part))
  const mtimes = await Promise.all(
    candidates.map(async (path) => {
      try {
        const info = await stat(path)
        return info.isFile() ? info.mtimeMs : null
      } catch {
        return null
      }
    })
  )
  return [version ?? null, ...mtimes]
}

async function sharedServerCwd(
  launch: ProviderProcessLaunch,
  resolveCwd?: (input: {
    cwd: string
    env: Readonly<Record<string, string | undefined>>
  }) => Promise<string> | string
): Promise<string> {
  // Never pin a chat's worktree folder (Windows cannot delete a pinned worktree, and WSL UNC
  // cwds break Windows credential detection). Each session passes its own `cwd` over ACP.
  const base = launch.env?.HOME?.trim() || launch.env?.USERPROFILE?.trim() || homedir()
  const candidate = resolveCwd ? await resolveCwd({ cwd: base, env: launch.env ?? {} }) : base
  try {
    if ((await stat(candidate)).isDirectory()) {
      return candidate
    }
  } catch {
    /* Fall back to launch.cwd when the home candidate is absent in tests or containers. */
  }
  return launch.cwd ?? candidate
}

/** Builds the shared server's launch spec and pool key, stripping all per-chat identity env. */
export async function acpSharedServerSpec(input: {
  launch: ProviderProcessLaunch
  prefixArgs?: readonly string[]
  stripArgs?: readonly string[]
  resolveArgs?: AcpSharedServerArgsResolver
  signal?: AbortSignal
  version?: string
  accountKey?: string
  isolatedProfile?: boolean
  authSignature?: string
  loginRevision?: number
  sharedToolProvider?: string
  resolveCwd?: (input: {
    cwd: string
    env: Readonly<Record<string, string | undefined>>
  }) => Promise<string> | string
}): Promise<AcpSharedServerSpec> {
  const { launch } = input
  const [generation, cwd] = await Promise.all([
    binaryGeneration(launch.command, input.prefixArgs ?? [], input.version),
    sharedServerCwd(launch, input.resolveCwd)
  ])
  const stripped = input.stripArgs?.length ? new Set(input.stripArgs) : null
  const keptArgs = stripped ? launch.args.filter((arg) => !stripped.has(arg)) : [...launch.args]
  // Relative --add-dir resolves against the shared server base cwd (never per-chat worktree) so
  // chats across different workspaces keep one pooled server root per account.
  const pathResolvedArgs = resolveRelativeSharedServerArgs(keptArgs, launch.cwd, cwd)
  // Normalize loopback NO_PROXY so relayed-MCP and plain chats share one server key and loopback works for all.
  const env: Record<string, string> = withLoopbackNoProxy(launch.env ?? {})
  for (const key of PER_CHAT_ENV_KEYS) {
    delete env[key]
  }
  if (input.sharedToolProvider) {
    env[ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV] = input.sharedToolProvider
  }
  const args = input.resolveArgs
    ? [
        ...(await input.resolveArgs({
          command: launch.command,
          prefixArgs: input.prefixArgs ?? [],
          args: pathResolvedArgs,
          env,
          cwd,
          ...(input.signal ? { signal: input.signal } : {})
        }))
      ]
    : pathResolvedArgs
  const envToDelete = [...new Set([...(launch.envToDelete ?? []), ...PER_CHAT_ENV_KEYS])].sort()
  const sortedEnv = Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const key = createHash('sha256')
    .update(
      JSON.stringify({
        command: launch.command,
        generation,
        args,
        cwd,
        env: sortedEnv,
        envToDelete,
        accountKey: input.accountKey ?? null,
        authSignature: input.authSignature ?? null,
        ...(input.loginRevision === undefined ? {} : { loginRevision: input.loginRevision })
      })
    )
    .digest('hex')
  const isolatedProfile = isLaunchIsolatedProfile({ args }, input.isolatedProfile)
  return {
    key,
    ...(input.accountKey === undefined ? {} : { accountKey: input.accountKey }),
    ...(input.loginRevision === undefined ? {} : { loginRevision: input.loginRevision }),
    ...(isolatedProfile ? { isolatedProfile: true } : {}),
    launch: {
      command: launch.command,
      args,
      cwd,
      env,
      envToDelete
    }
  }
}

/** Throws when the shared server pool or open attempt has already closed or aborted. */
export function assertSharedServerPoolOpen(
  closed: boolean,
  closedBeforeSpawn?: () => void,
  signal?: AbortSignal
): void {
  if (closed) {
    throw new AcpConnectionClosedError('ACP shared server pool is closed')
  }
  closedBeforeSpawn?.()
  if (signal?.aborted) {
    throw new AcpConnectionClosedError('ACP shared server open aborted')
  }
}

/** Whether a shared server identity falls under a login-invalidation retirement scope. */
export function matchesSharedServerRetireIdentity(
  accountKey: string | undefined,
  hasLoginRevision: boolean,
  scope: AcpSharedServerRetireScope,
  isolatedProfile = false
): boolean {
  if (scope === 'direct') {
    return hasLoginRevision
  }
  if (scope === 'all') {
    return accountKey !== undefined || hasLoginRevision
  }
  if (scope === 'host-shared') {
    return !isolatedProfile && (accountKey !== undefined || hasLoginRevision)
  }
  if ('accountKey' in scope) {
    return accountKey === scope.accountKey
  }
  return (accountKey !== undefined || hasLoginRevision) && accountKey !== scope.exceptAccountKey
}

/** Whether a shared server spec falls under a login-invalidation retirement scope. */
export function matchesSharedServerRetireScope(
  spec: AcpSharedServerSpec,
  scope: AcpSharedServerRetireScope
): boolean {
  return matchesSharedServerRetireIdentity(
    spec.accountKey,
    spec.loginRevision !== undefined,
    scope,
    spec.isolatedProfile === true
  )
}

/** Resolves a pool open input into its deterministic shared-server spec and key. */
export function resolveSharedServerOpenSpec(
  input: AcpSharedServerOpenInput,
  loginRevision: number | undefined,
  accountKey: string | undefined,
  signal?: AbortSignal
): Promise<AcpSharedServerSpec> {
  return acpSharedServerSpec({
    launch: input.launch,
    prefixArgs: input.prefixArgs,
    stripArgs: input.stripArgs,
    resolveArgs: input.resolveArgs,
    signal: signal ?? input.signal,
    version: input.version,
    accountKey,
    isolatedProfile: input.isolatedProfile,
    authSignature: input.authSignature,
    loginRevision,
    sharedToolProvider: input.sharedToolProvider,
    resolveCwd: input.resolveCwd
  })
}

/** Builds an `AcpSharedServerConfig` from pool config, open input, temp cleanup, and pool lifecycle callbacks. */
export function buildPooledSharedServerConfig(
  poolConfig: {
    handshakeTimeoutMs?: number
    sessionCloseTimeoutMs?: number
    spawnProcess?: SpawnAcpSharedServerProcess
  },
  input: AcpSharedServerOpenInput,
  cleanupTemp: (() => Promise<void>) | undefined,
  hooks: Pick<
    AcpSharedServerConfig,
    'onFreed' | 'onRetired' | 'onStopping' | 'managed' | 'relayPlacement'
  >
): AcpSharedServerConfig {
  return {
    clientInfo: input.clientInfo,
    clientCapabilities: input.clientCapabilities,
    onDiagnostic: input.options.onDiagnostic,
    spawnProcess: poolConfig.spawnProcess,
    handshakeTimeoutMs: poolConfig.handshakeTimeoutMs,
    sessionCloseTimeoutMs: poolConfig.sessionCloseTimeoutMs,
    cleanupTemp,
    ...hooks
  }
}

export function acpCredentialStoreKey(
  launch: ProviderProcessLaunch,
  credentialStoreKey?: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (credentialStoreKey) {
    return credentialStoreKey
  }
  let dir: string | undefined
  for (let i = 0; i < launch.args.length && !dir; i += 1) {
    const a = launch.args[i]!
    dir = /^--?gemini[-_]dir$/.test(a) ? launch.args[i + 1] : /^--?gemini[-_]dir=(.+)$/.exec(a)?.[1]
  }
  const env = launch.env
  const home =
    platform === 'win32' ? (env?.USERPROFILE ?? env?.HOME) : (env?.HOME ?? env?.USERPROFILE)
  const raw = dir ?? env?.GEMINI_HOME ?? home ?? launch.cwd ?? ''
  if (!raw) {
    return ''
  }
  const norm = (platform === 'win32' ? win32 : posix).normalize(raw).replace(/[\\/]+$/, '') || raw
  return platform === 'win32' ? norm.toLowerCase() : norm
}
