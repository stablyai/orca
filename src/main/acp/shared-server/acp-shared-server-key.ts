// Deterministic launch identity for a shared ACP server: chats share a process only when binary,
// version/mtime generation, launch flags, auth/account selection, and shared environment match.
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, posix, resolve, win32 } from 'node:path'
import {
  CALLER_IDENTITY_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { withLoopbackNoProxy } from '../../../shared/network/loopback-no-proxy'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { AcpConnectionClosedError } from '../transport/acp-errors'
import type { AcpSharedServerRetireScope } from '../launch/acp-launch-contract'
import { acpRunFolder } from '../launch/acp-private-temp'
import { resolveSharedServerTempRoot } from './acp-shared-server-process'
import type {
  AcpSharedServerConfig,
  AcpSharedServerOpenInput,
  SpawnAcpSharedServerProcess
} from './acp-shared-server-types'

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

function resolveRelativeLogFileArgs(args: readonly string[], launchCwd?: string): string[] {
  if (!launchCwd) {
    return [...args]
  }
  const out: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!
    if (arg === '--log-file' || arg === '-log-file') {
      out.push(arg)
      const next = args[i + 1]
      if (next !== undefined) {
        out.push(isAbsolute(next) ? next : resolve(launchCwd, next))
        i += 1
      }
      continue
    }
    const inline = /^(--?log-file=)(.+)$/.exec(arg)
    if (inline && !isAbsolute(inline[2]!)) {
      out.push(`${inline[1]!}${resolve(launchCwd, inline[2]!)}`)
      continue
    }
    out.push(arg)
  }
  return out
}

/** Builds the shared server's launch spec and pool key, stripping all per-chat identity env. */
export async function acpSharedServerSpec(input: {
  launch: ProviderProcessLaunch
  prefixArgs?: readonly string[]
  stripArgs?: readonly string[]
  version?: string
  accountKey?: string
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
  const args = resolveRelativeLogFileArgs(keptArgs, launch.cwd)
  // Normalize loopback NO_PROXY so relayed-MCP and plain chats share one server key and loopback works for all.
  const env: Record<string, string> = withLoopbackNoProxy(launch.env ?? {})
  for (const key of PER_CHAT_ENV_KEYS) {
    delete env[key]
  }
  if (input.sharedToolProvider) {
    env[ORCA_SHARED_TOOL_PROCESS_PROVIDER_ENV] = input.sharedToolProvider
  }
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
  return {
    key,
    ...(input.accountKey === undefined ? {} : { accountKey: input.accountKey }),
    ...(input.loginRevision === undefined ? {} : { loginRevision: input.loginRevision }),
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
  scope: AcpSharedServerRetireScope
): boolean {
  if (scope === 'direct') {
    return hasLoginRevision
  }
  if (scope === 'all') {
    return accountKey !== undefined || hasLoginRevision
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
  return matchesSharedServerRetireIdentity(spec.accountKey, spec.loginRevision !== undefined, scope)
}

/** Resolves a pool open input into its deterministic shared-server spec and key. */
export function resolveSharedServerOpenSpec(
  input: AcpSharedServerOpenInput,
  loginRevision: number | undefined,
  accountKey: string | undefined
): Promise<AcpSharedServerSpec> {
  return acpSharedServerSpec({
    launch: input.launch,
    prefixArgs: input.prefixArgs,
    stripArgs: input.stripArgs,
    version: input.version,
    accountKey,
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

/** Allocates a private temp folder for a shared server launch and returns its env overlay + cleanup. */
export async function withSharedServerTempDirectory(
  launch: ProviderProcessLaunch,
  dataDirectory: string,
  agent: string,
  logger?: StructuredAgentSessionLogger
): Promise<{ launch: ProviderProcessLaunch; cleanupTemp: () => Promise<void> }> {
  const root = await resolveSharedServerTempRoot(join(dataDirectory, 'acp-temp', agent))
  const folder = await acpRunFolder(root, logger)
  return {
    cleanupTemp: folder.remove,
    launch: {
      ...launch,
      env: { ...launch.env, TMPDIR: folder.path, TEMP: folder.path, TMP: folder.path }
    }
  }
}

/** Tracks one unref'd idle-stop timer per pooled shared server. */
export class AcpSharedServerIdleTimers<
  Server extends { readonly leases: { readonly size: number }; readonly exited: boolean }
> {
  private readonly timers = new Map<Server, ReturnType<typeof setTimeout>>()

  schedule(server: Server, delayMs: number, onIdle: () => void): void {
    if (server.leases.size > 0 || this.timers.has(server)) {
      return
    }
    const timer = setTimeout(() => {
      this.timers.delete(server)
      if (server.leases.size === 0 && !server.exited) {
        onIdle()
      }
    }, delayMs)
    timer.unref?.()
    this.timers.set(server, timer)
  }

  cancel(server: Server): void {
    clearTimeout(this.timers.get(server))
    this.timers.delete(server)
  }
}
