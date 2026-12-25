// Sessions share a server until its launch configuration changes or the server is removed.
import { homedir } from 'node:os'
import { isAbsolute, resolve as resolvePath } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { stripInheritedOrcaIdentityEnv } from '../../ipc/pty/host-env/inherited-orca-identity-env'
import { removeAppImageRuntimeEnv } from '../../pty/shell-startup/appimage-terminal-env'
import { resolveCommandOnLocalPath } from '../../command-path/command-path-resolver'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import { readNetworkProxySettings } from '../../browser/network/execution-routes/browser-network-proxy-settings-source'
import {
  dropProxyEnvOverriddenBy,
  withSettingsProxyEnv
} from '../../network/configured-proxy-child-env'
import { RelayRefusal } from '../../bots/tool-relay/bot-tool-relay-requests'
import { answerUnavailable } from '../../bots/tool-relay/bot-tool-relay-sign-in-answer'
import { sharedMcpProcessServers, type McpCommandServer } from '../mcp-shared-process-servers'
import {
  answerNoSession,
  answerParseError,
  answerSessionGone,
  cut as isCut
} from './shared-mcp-http-answers'
import type { isInitializeRequest as IsInitializeRequestFn } from '@modelcontextprotocol/sdk/types.js'
import type { SharedMcpLaunch, SharedMcpProcess, SharedMcpStartFailed } from './shared-mcp-process'
import { mcpBaseEnvironment, mcpProxyFingerprint } from './shared-mcp-proxy-env'

type SharedMcpRuntimeModules = {
  isInitializeRequest: typeof IsInitializeRequestFn
  SharedMcpProcess: typeof SharedMcpProcess
  SharedMcpStartFailed: typeof SharedMcpStartFailed
}
let runtimeModulesLoader: Promise<SharedMcpRuntimeModules> | null = null

function loadSharedMcpRuntimeModules(): Promise<SharedMcpRuntimeModules> {
  runtimeModulesLoader ??= Promise.all([
    import('@modelcontextprotocol/sdk/types.js'),
    import('./shared-mcp-process')
  ])
    .then(([{ isInitializeRequest }, { SharedMcpProcess, SharedMcpStartFailed }]) => ({
      isInitializeRequest,
      SharedMcpProcess,
      SharedMcpStartFailed
    }))
    .catch((error: unknown) => {
      runtimeModulesLoader = null
      throw error
    })
  return runtimeModulesLoader
}

/** A start that failed is answered as failed for this long, so agents retrying can't spawn in a loop. */
const FAILED_START_MS = 10_000
/** How long a new child waits for the one it replaces to exit (its port, its lock), at most. */
const REPLACED_EXIT_MS = 5_000

export type RelayProcesses = Pick<SharedMcpProcesses, 'handle' | 'close'>

export type SharedMcpProcessRequest = {
  folder: string
  serverId: string
  req: IncomingMessage
  res: ServerResponse
  /** The POST body, already read. */
  body: Buffer | undefined
  /** The relay's cut: the token was revoked, or the relay closed. */
  signal?: AbortSignal
  normalizeForAntigravity?: boolean
}

/** Where the server comes from and how its launch is built: the host list and the login shell. */
type Deps = {
  servers: (folder: string) => Promise<ReadonlyMap<string, McpCommandServer>>
  prepare: (
    server: McpCommandServer,
    settings?: NetworkProxySettings | null,
    baseEnv?: Readonly<Record<string, string>>
  ) => Promise<SharedMcpLaunch>
}

/** The user's login-shell environment with the server's own env over it, run from `cwd`. */
export async function prepareMcpCommandLaunch(
  server: Pick<McpCommandServer, 'command' | 'args' | 'env'>,
  cwd = homedir(),
  settings = readNetworkProxySettings(),
  shellBaseEnv?: Readonly<Record<string, string>>
): Promise<SharedMcpLaunch> {
  const baseEnv = shellBaseEnv ? { ...shellBaseEnv } : await mcpBaseEnvironment()
  // It serves every session, so it carries none's identity or AppImage mount environment.
  const env = stripInheritedOrcaIdentityEnv(baseEnv)
  removeAppImageRuntimeEnv(env)
  // Settings proxy sits under the server's own env, as terminals get it.
  const proxyEnv = withSettingsProxyEnv(env, settings)
  if (proxyEnv) {
    Object.assign(env, proxyEnv)
  }
  // Case-insensitive on Windows, so the server's `Path` replaces the shell's `PATH`.
  const serverEnv = server.env ?? {}
  dropProxyEnvOverriddenBy(env, serverEnv, process.platform)
  const withServer = overlayEnvironmentVariables(env, serverEnv, process.platform)
  const expanded =
    server.command.startsWith('~/') ||
    (process.platform === 'win32' && server.command.startsWith('~\\'))
      ? resolvePath(homedir(), server.command.slice(2))
      : server.command
  const command =
    isAbsolute(expanded) || !/[\\/]/.test(expanded) ? expanded : resolvePath(cwd, expanded)
  const program = await resolveCommandOnLocalPath(command, { env: withServer, cwd })
  if (!program) {
    throw new Error(`${server.command} wasn’t found on this computer`)
  }
  return { program, args: server.args, env: withServer, cwd }
}

export class SharedMcpProcesses {
  private readonly running = new Map<string, SharedMcpProcess>()
  /** A server's failed start while its window lasts, which removes it. */
  private readonly failed = new Map<string, { fingerprint: string; expiry: NodeJS.Timeout }>()
  /** Every pending exit of a server's stopped children, which its next child waits for. */
  private readonly exiting = new Map<string, Promise<void>>()
  private readonly deps: Deps

  constructor(deps: Partial<Deps> = {}) {
    this.deps = {
      servers: sharedMcpProcessServers,
      prepare: (server, settings, baseEnv) =>
        prepareMcpCommandLaunch(server, undefined, settings, baseEnv),
      ...deps
    }
  }

  async handle(request: SharedMcpProcessRequest): Promise<void> {
    const { req, res, body, signal } = request
    // A deleted bot's token, or the relay closing, cuts its open calls and streams here too.
    const cut = (): void => void res.destroy()
    // One revoked while the relay read its body never reaches the child.
    signal?.throwIfAborted()
    signal?.addEventListener('abort', cut, { once: true })
    try {
      const parsed = body === undefined ? undefined : parseJson(body)
      if (parsed === INVALID) {
        answerParseError(res)
        return
      }
      // An initialize whose child stopped while it waited gets one more try, with a new child.
      for (let tries = 0; tries < 2; tries += 1) {
        if (await this.handleOnce(request, parsed)) {
          return
        }
      }
      answerUnavailable(req, res, body)
    } finally {
      signal?.removeEventListener('abort', cut)
    }
  }

  /** False when the child stopped before it could answer an initialize. */
  private async handleOnce(
    { folder, serverId, req, res, body, normalizeForAntigravity }: SharedMcpProcessRequest,
    parsed: unknown
  ): Promise<boolean> {
    const key = `${folder}\0${serverId}`
    const server = (await this.deps.servers(folder)).get(serverId)
    if (!server) {
      this.running.get(key)?.stop()
      throw new RelayRefusal(404, 'This server isn’t shared on this computer any more.')
    }
    const { isInitializeRequest, SharedMcpProcess, SharedMcpStartFailed } =
      await loadSharedMcpRuntimeModules()
    const baseEnv = await mcpBaseEnvironment()
    // Read after the last await before start(), so concurrent first initializes share one child.
    const settings = readNetworkProxySettings()
    // The awaits above can span an unshare, and reconcile stops nothing while no child is running.
    const current = (await this.deps.servers(folder)).get(serverId)
    if (!current) {
      this.running.get(key)?.stop()
      throw new RelayRefusal(404, 'This server isn’t shared on this computer any more.')
    }
    const fingerprint = mcpProxyFingerprint(current, settings, baseEnv)
    // Hung up, revoked, or cut by the relay closing while this waited: retire nothing for it.
    if (isCut(res)) {
      return true
    }
    let process = this.running.get(key)
    if (process && process.fingerprint !== fingerprint) {
      process.stop()
      process = undefined
    }
    if (!process) {
      // A session from a child that stopped, or ran an older command: its agent starts over.
      if (req.headers['mcp-session-id'] !== undefined) {
        answerSessionGone(res)
        return true
      }
      if (req.method !== 'POST' || !isInitializeRequest(parsed)) {
        answerNoSession(res)
        return true
      }
      const failed = this.failed.get(key)
      if (failed?.fingerprint === fingerprint) {
        answerUnavailable(req, res, body)
        return true
      }
      process = this.start(key, current, fingerprint, SharedMcpProcess, settings, baseEnv)
    }
    try {
      return await process.handle(req, res, parsed, normalizeForAntigravity)
    } catch (error) {
      if (error instanceof SharedMcpStartFailed) {
        // Every agent waiting on that start lands here; the first records it. One a newer start
        // replaced (its command changed) failed nothing, so it can't hide that start's failure.
        const latest = this.running.get(key)
        if (!this.failed.has(key) && (latest === undefined || latest === process)) {
          console.warn(
            `[mcp-servers] ${current.name}'s shared process couldn’t start`,
            error.reason
          )
          this.recordFailedStart(key, fingerprint)
        }
      }
      if (res.headersSent) {
        res.destroy()
      } else {
        answerUnavailable(req, res, body)
      }
      return true
    }
  }

  /** Stops the children of servers in `folder` that are gone, no longer shared or changed. */
  async reconcile(folder: string): Promise<void> {
    const prefix = `${folder}\0`
    if (![...this.running.keys()].some((key) => key.startsWith(prefix))) {
      return
    }
    const servers = await this.deps.servers(folder).catch(() => null)
    if (servers === null) {
      return
    }
    const baseEnv = await mcpBaseEnvironment()
    const settings = readNetworkProxySettings()
    for (const [key, process] of this.running) {
      if (!key.startsWith(prefix)) {
        continue
      }
      const server = servers.get(key.slice(prefix.length))
      if (!server || mcpProxyFingerprint(server, settings, baseEnv) !== process.fingerprint) {
        process.stop()
      }
    }
  }

  /** Orca is quitting: every child is killed now. */
  close(): void {
    for (const process of this.running.values()) {
      process.stop(true)
    }
    this.running.clear()
    for (const key of this.failed.keys()) {
      this.clearFailedStart(key)
    }
  }

  private recordFailedStart(key: string, fingerprint: string): void {
    const expiry = setTimeout(() => this.failed.delete(key), FAILED_START_MS)
    expiry.unref()
    this.failed.set(key, { fingerprint, expiry })
  }

  private clearFailedStart(key: string): void {
    clearTimeout(this.failed.get(key)?.expiry)
    this.failed.delete(key)
  }

  private start(
    key: string,
    server: McpCommandServer,
    fingerprint: string,
    ProcessClass: typeof SharedMcpProcess,
    settings: NetworkProxySettings | null,
    baseEnv: Readonly<Record<string, string>>
  ): SharedMcpProcess {
    this.clearFailedStart(key)
    const process = new ProcessClass(
      server.name,
      fingerprint,
      async () => {
        await this.exiting.get(key)
        if (this.running.get(key) !== process) {
          throw new Error('Replaced before start')
        }
        return this.deps.prepare(server, settings, baseEnv)
      },
      (stopped) => {
        if (this.running.get(key) === stopped) {
          this.running.delete(key)
        }
        const exit = Promise.all([
          this.exiting.get(key),
          Promise.race([stopped.exited, delay(REPLACED_EXIT_MS)])
        ]).then(() => undefined)
        this.exiting.set(key, exit)
        void exit.then(() => {
          if (this.exiting.get(key) === exit) {
            this.exiting.delete(key)
          }
        })
      }
    )
    this.running.set(key, process)
    return process
  }
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms).unref())

const INVALID = Symbol('invalid JSON')

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    return INVALID
  }
}

export const sharedMcpProcesses = new SharedMcpProcesses()
