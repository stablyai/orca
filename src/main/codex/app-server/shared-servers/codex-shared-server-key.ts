import { createHash, randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import {
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV
} from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { compareAppVersions } from '../../../../shared/app-lifecycle/identity/app-version'
import { parseCodexCliVersion } from '../../../../shared/agent-launch/startup/codex-cli-installation'
import {
  CODEX_DISABLE_PLUGINS_ARGS,
  CODEX_FILE_AUTH_STORE_ARGS
} from '../../../codex-cli/codex-read-only-app-server-args'
import { readCodexAuthIdentity } from '../../../codex-accounts/credentials/codex-auth-identity'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { codexApiKeyDigest } from '../../structured/launch/codex-provider-refresh'
import { readCodexHomeFile } from '../../structured/launch/codex-configured-launch-defaults'
import type { CodexSharedServerPool } from './codex-shared-server-pool'
import type { CodexLaunchAccountBinding } from '../codex-app-server-connection-types'
import type { CodexAppServerLaunch } from '../codex-app-server-connection'
import { parseTomlKeyPath } from '../../configuration/toml/config-toml-key-path'

const THREAD_UNLOAD_DELAY = 'thread_unload_delay_secs'
const DISABLE_PLUGINS = CODEX_DISABLE_PLUGINS_ARGS[1]
const FILE_AUTH_STORE = CODEX_FILE_AUTH_STORE_ARGS[1]

/** Per-chat keys: each thread gets them through shell_environment_policy.set, never the shared env. */
const PER_CHAT_ENV_KEYS = [
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  'ORCA_TERMINAL_HANDLE',
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
] as const

export type CodexSharedServerFreshStartCheck = (
  chatLaunch: CodexAppServerLaunch,
  serverLaunch: CodexAppServerLaunch
) => Promise<(() => Error | null) | null>

export type CodexSharedServerOpenOptions = {
  sessionId: string
  /** Its run may outlive this app; false for a chat whose tools end with it (a bot's). */
  keepable?: boolean
  /** skills/extraRoots/set replaces the whole process's list, so the roots are part of the key. */
  skillRoots: readonly string[]
  /** What the launch's `codex --version` reported; part of the drain generation. */
  codexVersion?: string | null
  start?: { startedFor: string | undefined; passive: boolean; current: () => boolean } | undefined
  freshStart?: CodexSharedServerFreshStartCheck
  launchAccount?: CodexLaunchAccountBinding
}

export type CodexSharedServerSpec = {
  key: string
  codexVersion?: string | null
  launch: CodexAppServerLaunch
  /** This chat's own identity values, set on each of its threads' commands instead. */
  chatEnv: Readonly<Record<string, string>>
  launchAccount?: CodexLaunchAccountBinding
}

// The pool has already reserved leases when the first chat reaches the spawn gate.
// A refusal there means no process existed, so joined chats can retry without an exit event.
class SharedSpawnRefused extends Error {
  constructor(
    readonly owner: () => Promise<void>,
    cause: unknown
  ) {
    super('The chat starting this shared server withdrew before spawn', { cause })
  }
}

function sharedSpawnCheck(check: () => Promise<void>) {
  return async () => {
    try {
      await check()
    } catch (error) {
      throw new SharedSpawnRefused(check, error)
    }
  }
}

export async function openSharedCodexChat(
  pool: Pick<CodexSharedServerPool, 'open'>,
  launch: CodexAppServerLaunch,
  handlers: Parameters<CodexSharedServerPool['open']>[1],
  options: CodexSharedServerOpenOptions
) {
  const check = launch.beforeSpawn
  const chatHandlers: typeof handlers = {
    ...handlers,
    onClose: (error) => {
      if (!(error instanceof SharedSpawnRefused)) {
        handlers.onClose?.(error)
      }
    },
    onExit: (error, exit) => {
      if (!(error instanceof SharedSpawnRefused)) {
        handlers.onExit?.(error, exit)
      }
    }
  }
  if (check) {
    chatHandlers.onSpawned = async (pid) => {
      await check()
      await handlers.onSpawned?.(pid)
    }
  }
  for (;;) {
    try {
      return await pool.open(launch, chatHandlers, options)
    } catch (error) {
      if (!(error instanceof SharedSpawnRefused)) {
        throw error
      }
      if (error.owner === check) {
        throw error.cause
      }
      if (check) {
        await check()
      }
      if (options.start?.current() === false) {
        throw new Error('Codex launch superseded')
      }
    }
  }
}

/** Drain generation: the version this launch's `codex --version` reported, plus the mtimes of the
 *  command and every absolute path it names, so an upgraded Codex gets new servers. */
async function launchGeneration(
  launch: CodexAppServerLaunch,
  codexVersion: string | null
): Promise<unknown[]> {
  const paths = [launch.command, ...launch.args].filter((part) => isAbsolute(part))
  const mtimes = await Promise.all(
    paths.map(async (path) => {
      try {
        return (await stat(path)).mtimeMs
      } catch {
        return null
      }
    })
  )
  // Without a version an upgrade can't be told apart (a PATH shim's target changes, its mtime
  // doesn't): never share, so a chat can't be leased a server still running the old binary.
  return codexVersion === null ? [randomUUID()] : [codexVersion, ...mtimes]
}

function canUnloadImmediately(args: readonly string[], version: string | null): boolean {
  return (
    version !== null &&
    compareAppVersions(version, '0.154.0') >= 0 &&
    args.at(-1) === 'app-server' &&
    !configValues(args).some(
      (value) => parseTomlKeyPath(value)?.segments[0] === THREAD_UNLOAD_DELAY
    )
  )
}

function launchHome(launch: CodexAppServerLaunch): string {
  const home = launch.envToDelete?.includes('CODEX_HOME') ? undefined : launch.env?.CODEX_HOME
  return home || getSystemCodexHomePath()
}

/** A sibling lease can keep an unsubscribed writer locked for 30 minutes. Start each
 *  rotatable chat on its own process from the outset if release cannot unload the thread. */
export async function codexNeedsOwnProviderServer(
  launch: CodexAppServerLaunch & { codexVersion?: string; resumeThreadId?: string | null }
): Promise<boolean> {
  if (canUnloadImmediately(launch.args, parseCodexCliVersion(launch.codexVersion ?? null))) {
    return false
  }
  const home = launchHome(launch)
  try {
    // Codex can open a thread before the file key exists. A saved thread may also
    // use a configured provider other than today's default.
    const [config, auth] = await Promise.all([
      readCodexHomeFile(home, 'config.toml'),
      readCodexHomeFile(home, 'auth.json')
    ])
    const { model_provider, model_providers } = parseToml(config)
    return (
      (model_provider !== undefined && model_provider !== 'openai') ||
      (!!launch.resumeThreadId &&
        Object.keys(model_providers ?? {}).some((id) => id !== 'openai')) ||
      codexApiKeyDigest(auth) !== null
    )
  } catch {
    // Either file might be in the middle of a switch.
    return true
  }
}

/** Separate cached file keys and subscription identities, but ignore routine token refreshes. */
async function launchLogin(launch: CodexAppServerLaunch): Promise<unknown[]> {
  try {
    const contents = await readCodexHomeFile(launchHome(launch), 'auth.json')
    const key = codexApiKeyDigest(contents)
    const login = readCodexAuthIdentity(contents)
    return [
      login?.providerAccountId,
      login?.workspaceAccountId,
      login?.email,
      ...(key ? [key] : [])
    ]
  } catch {
    // Never match a cached credential when auth is being replaced.
    return [randomUUID()]
  }
}

/** Chats share a server only when binary, flags, account home, credentials, base env and skill roots match. */
export async function codexSharedServerSpec(
  launch: CodexAppServerLaunch,
  skillRoots: readonly string[],
  codexVersion: string | null = null,
  launchAccount?: CodexLaunchAccountBinding
): Promise<CodexSharedServerSpec> {
  const configs = configValues(launch.args)
  const version = parseCodexCliVersion(codexVersion)
  const unloadsAtOnce = canUnloadImmediately(launch.args, version)
  const [generation, login] = await Promise.all([
    launchGeneration(launch, codexVersion),
    unloadsAtOnce ? launchLogin(launch) : undefined
  ])
  // Codex otherwise keeps an idle unsubscribed writer beyond the resume retry budget.
  const args = unloadsAtOnce
    ? [...launch.args.slice(0, -1), '-c', `${THREAD_UNLOAD_DELAY}=0`, 'app-server']
    : launch.args
  // A --config value may be a path Codex resolves from its folder, so such a launch keeps its own.
  const cwd = configs.some(
    (value) => value !== DISABLE_PLUGINS && value !== FILE_AUTH_STORE && !isOrcaHooksState(value)
  )
    ? launch.cwd
    : sharedServerFolder(launch)
  const env = { ...launch.env }
  const chatEnv: Record<string, string> = {}
  for (const key of PER_CHAT_ENV_KEYS) {
    const value = env[key]
    if (typeof value === 'string') {
      chatEnv[key] = value
    }
    delete env[key]
  }
  const envToDelete = [...new Set([...(launch.envToDelete ?? []), ...PER_CHAT_ENV_KEYS])].sort()
  const key = createHash('sha256')
    .update(
      JSON.stringify({
        command: launch.command,
        generation,
        login,
        args,
        env: Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        envToDelete,
        skillRoots,
        cwd
      })
    )
    .digest('hex')
  return {
    key,
    codexVersion: version,
    // Otherwise the stock CLI runs the same from any folder, and a worktree cwd would pin that
    // folder (Windows can't delete it) for every chat on the server.
    launch: {
      command: launch.command,
      args,
      cwd,
      env,
      envToDelete,
      ...(launch.beforeSpawn ? { beforeSpawn: sharedSpawnCheck(launch.beforeSpawn) } : {})
    },
    chatEnv,
    ...(launchAccount ? { launchAccount } : {})
  }
}

/** Codex reads `<folder>/.codex/config.toml` as project config unless that folder is CODEX_HOME,
 *  so a server started in home under another CODEX_HOME would load the user's ~/.codex twice. */
function sharedServerFolder(launch: CodexAppServerLaunch): string {
  const codexHome = launch.env?.CODEX_HOME
  return codexHome && isAbsolute(codexHome) && !launch.envToDelete?.includes('CODEX_HOME')
    ? codexHome
    : homedir()
}

function configValues(args: readonly string[]): string[] {
  return args.flatMap((arg, index) => {
    if (arg === '-c' || arg === '--config') {
      return [args[index + 1] ?? '']
    }
    const inline = /^(?:--config=|-c=?)(.+)$/.exec(arg)
    return inline ? [inline[1]!] : []
  })
}

const HOOK_STATE_OFF = /"((?:[^"\\]|\\.)*)"=\{enabled=false\}/g

/** Orca's own hooks-off override (`hooks.state={"<absolute hooks.json>:<event>:<g>:<h>"=
 *  {enabled=false},…}`): every entry names a hooks.json by absolute path, so nothing in it
 *  depends on the folder. Any other hooks.state value counts as folder-sensitive. */
function isOrcaHooksState(value: string): boolean {
  const body = /^hooks\.state=\{(.+)\}$/.exec(value)?.[1]
  if (!body || body.replace(HOOK_STATE_OFF, '').replace(/,/g, '') !== '') {
    return false
  }
  return [...body.matchAll(HOOK_STATE_OFF)].every((match) => {
    let trustKey: string
    try {
      trustKey = JSON.parse(`"${match[1]}"`)
    } catch {
      return false
    }
    return isAbsolute(trustKey.split(':').slice(0, -3).join(':'))
  })
}
