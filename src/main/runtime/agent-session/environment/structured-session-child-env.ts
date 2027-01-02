/** Name children by stable Orca session id; provider ids rotate on clear. Reject cross-host claims; retain worker handles for non-orchestration surfaces.
 * Pin the CLI by absolute launcher and user-data path because login shells can reorder PATH; older CLIs refuse the structured marker.
 * Reuse the PTY CLI-path rule: Linux installs as orca-ide to avoid GNOME Orca (#7904). Never fall back to bare or inherited launchers.
 * Empty remote selectors to mask the parent env; explicit flags still work, and login profiles can re-export selectors.
 * Omit pane identity: hooks and mobile status assume a live PTY leaf. Resolve worker identity at every spawn, including recovery and clear. */

import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import {
  CALLER_IDENTITY_ENV,
  ORCA_AGENT_SESSION_ID_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV
} from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  ORCA_SCRUB_SAFE_LAUNCH_ENV,
  ORCA_SCRUB_SAFE_PANE_ENV
} from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { ORCA_STRUCTURED_SESSION_ENV } from '../../../../shared/agent-launch/environment/structured-session-marker'
import { withCliRuntimeOnPath } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import { withCliRuntimeOnPathAsync } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { inheritsAgyDefault } from '../../../antigravity/credentials/native-credential-slot'
import { envValue } from '../../../antigravity/chat/antigravity-chat-credential'
import {
  isValidEnvironmentVariableName,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'
import { withSelectedCodexHomeForOtherAgent } from './structured-chat-codex-home-env'
import { prependOrcaCliDirToChildPath } from '../../../cli/launchers/orca-cli-child-path'
import { AGENT_HOOK_RUNTIME_ENV_KEYS } from '../../../pty/host-env/spawn-env-keys'
import { REMOTE_RUNTIME_SELECTOR_ENV_KEYS } from '../../../pty/host-env/inherited-orca-identity-env'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import { resolveStructuredWorkerIdentityForSession } from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { PROXY_ENVIRONMENT_KEYS } from '#shared/network/network-proxy'
import { explicitAgentLaunchEnvKeys } from './structured-agent-launch-env'

const PROXY_ENV_KEY_SET = new Set(PROXY_ENVIRONMENT_KEYS.map((key) => key.toUpperCase()))

/** Remove inherited pane identity so hooks and the CLI cannot attribute the chat to the host's launching pane; the seal keeps a worker's own handle. */
export const STRUCTURED_CHILD_ENV_TO_DELETE: readonly string[] = [
  'ORCA_PANE_KEY',
  'ORCA_TAB_ID',
  'ORCA_WORKTREE_ID',
  'ORCA_WORKSPACE_ID',
  'ORCA_TERMINAL_HANDLE',
  'ORCA_AGENT_LAUNCH_TOKEN',
  ORCA_SCRUB_SAFE_PANE_ENV,
  ORCA_SCRUB_SAFE_LAUNCH_ENV,
  ...AGENT_HOOK_RUNTIME_ENV_KEYS
]

export type SealedStructuredSessionChild = {
  env: Record<string, string>
  /** Removed from what the child inherits, after `env` is laid over it. */
  envToDelete: string[]
  /** Reapply session identity when agents rebuild command env. Exclude the child-only spawn token and PATH, which would freeze login-shell restoration; Codex core already inherits PATH. */
  commandEnv: Record<string, string>
}

/** Strip the inherited keys composition names; sealed identity keys survive. Put cliRuntimeCommand's directory behind this app's CLI so the Node launcher finds its runtime. */
export function sealStructuredSessionChild(input: {
  sessionId: string
  spawnToken: string
  env: Record<string, string>
  inheritedEnvToDelete: readonly string[]
  cliRuntimeCommand?: string
}): SealedStructuredSessionChild {
  // Why: pair before naming the child so this app's CLI dir stays ahead of a runtime dir holding another `orca`.
  const paired = input.cliRuntimeCommand
    ? withCliRuntimeOnPath(input.cliRuntimeCommand, input.env, { platform: process.platform })
    : input.env
  const identity = childIdentity(input.sessionId, paired)
  const named = new Set([...Object.keys(identity.commandEnv), ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV])
  return {
    env: { ...identity.env, [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: input.spawnToken },
    envToDelete: input.inheritedEnvToDelete.filter((key) => !named.has(key)),
    commandEnv: identity.commandEnv
  }
}

/** Async counterpart to sealStructuredSessionChild, keeping runtime PATH pairing off the main thread. */
async function sealStructuredSessionChildAsync(input: {
  sessionId: string
  spawnToken: string
  env: Record<string, string>
  inheritedEnvToDelete: readonly string[]
  cliRuntimeCommand?: string
}): Promise<SealedStructuredSessionChild> {
  const paired = input.cliRuntimeCommand
    ? await withCliRuntimeOnPathAsync(input.cliRuntimeCommand, input.env, {
        platform: process.platform
      })
    : input.env
  const identity = childIdentity(input.sessionId, paired)
  const named = new Set([...Object.keys(identity.commandEnv), ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV])
  return {
    env: { ...identity.env, [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: input.spawnToken },
    envToDelete: input.inheritedEnvToDelete.filter((key) => !named.has(key)),
    commandEnv: identity.commandEnv
  }
}

function childIdentity(
  sessionId: string,
  childEnv: Record<string, string>
): { env: Record<string, string>; commandEnv: Record<string, string> } {
  const identity = resolveStructuredWorkerIdentityForSession(sessionId, null)
  const named: Record<string, string> = {
    ...(identity ? { ORCA_TERMINAL_HANDLE: identity.handle } : {}),
    [ORCA_AGENT_SESSION_ID_ENV]: sessionId,
    [ORCA_STRUCTURED_SESSION_ENV]: '1'
  }
  const env = { ...childEnv, ...named }
  return { env, commandEnv: { ...named, ...applyThisAppCli(env) } }
}

/** Without an installed app environment, no user-data root is known; inventing one would write the CLI shim into the wrong directory. */
function applyThisAppCli(env: Record<string, string>): Record<string, string> {
  delete env.ORCA_CLI_COMMAND
  if (!hasAppEnvironment()) {
    return {}
  }
  const app = getAppEnvironment()
  const userDataPath = app.getPath('userData')
  const isPackaged = app.isPackaged()
  const set: Record<string, string> = { ORCA_USER_DATA_PATH: userDataPath }
  for (const key of REMOTE_RUNTIME_SELECTOR_ENV_KEYS) {
    set[key] = ''
  }
  Object.assign(env, set)
  const launcher = prependOrcaCliDirToChildPath(env, {
    isPackaged,
    userDataPath,
    resourcesPath: process.resourcesPath ?? null
  })
  if (launcher) {
    set.ORCA_CLI_COMMAND = launcher
    env.ORCA_CLI_COMMAND = launcher
  } else {
    console.warn(
      "[structured-session] This app's CLI launcher did not resolve; the session's child has no ORCA_CLI_COMMAND."
    )
  }
  return set
}

/** A sealed child's environment without its caller identity; the structured marker stays, so
 *  Orca's CLI refuses to guess a caller rather than name another chat. */
export function withoutCallerIdentity(
  env: Readonly<Record<string, string>>,
  envToDelete: readonly string[]
): { env: Record<string, string>; envToDelete: string[] } {
  const kept = Object.fromEntries(
    Object.entries(env).filter(([key]) => !CALLER_IDENTITY_ENV.includes(key))
  )
  return { env: kept, envToDelete: [...new Set([...envToDelete, ...CALLER_IDENTITY_ENV])] }
}

/** A chat's seal with no caller, for a shared tool process that a non-chat spawn may start: it keeps
 *  this environment for every later chat, so it carries the marker and this app's CLI too. */
export function sealSharedToolProcessChild(
  env: Readonly<Record<string, string>>,
  envToDelete: readonly string[]
): { env: Record<string, string>; envToDelete: string[] } {
  const caseInsensitive = process.platform === 'win32'
  const scratchKeys = new Set([NATIVE_CHAT_SCRATCH_DIR_ENV, LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV])
  const sealed: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(env).filter(
        ([key]) => !scratchKeys.has(caseInsensitive ? key.toUpperCase() : key)
      )
    ),
    [ORCA_STRUCTURED_SESSION_ENV]: '1'
  }
  applyThisAppCli(sealed)
  return withoutCallerIdentity(sealed, [
    ...envToDelete,
    ...STRUCTURED_CHILD_ENV_TO_DELETE,
    NATIVE_CHAT_SCRATCH_DIR_ENV,
    LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
  ])
}

/** Layer session-scoped project env under agent env without resurrecting scrubbed keys. */
export function mergeSessionEnvironment(
  sessionEnv: Readonly<Record<string, string>> | null,
  agentEnv: Record<string, string>,
  inheritedEnvToDelete: readonly string[],
  platform: NodeJS.Platform = process.platform,
  explicitLaunchEnv: Readonly<Record<string, string>> = {}
): { env: Record<string, string>; inheritedEnvToDelete: readonly string[] } {
  if (!sessionEnv || Object.keys(sessionEnv).length === 0) {
    return { env: agentEnv, inheritedEnvToDelete }
  }
  const caseInsensitive = platform === 'win32'
  const normalize = (key: string): string => (caseInsensitive ? key.toUpperCase() : key)
  if (
    inheritsAgyDefault(agentEnv) &&
    envValue(sessionEnv, 'AGY_UNIFIED_LOGIN', platform) &&
    envValue(explicitLaunchEnv, 'AGY_UNIFIED_LOGIN', platform) === undefined
  ) {
    agentEnv = { ...agentEnv }
    delete agentEnv.AGY_UNIFIED_LOGIN
  }
  // A project proxy in sessionEnv overrides the app-wide proxy baked into agentEnv, unless the
  // launch itself set that variable explicitly (explicit agent env still wins).
  const explicitKeys = new Set(
    (explicitAgentLaunchEnvKeys(explicitLaunchEnv) ?? Object.keys(explicitLaunchEnv)).map(normalize)
  )
  const proxyOverrides = new Set(
    Object.keys(sessionEnv)
      .map(normalize)
      .filter((key) => PROXY_ENV_KEY_SET.has(key.toUpperCase()) && !explicitKeys.has(key))
  )
  if (proxyOverrides.size > 0) {
    agentEnv = { ...agentEnv }
    for (const key of Object.keys(agentEnv)) {
      if (proxyOverrides.has(normalize(key))) {
        delete agentEnv[key]
      }
    }
  }
  const shadowed = new Set(Object.keys(agentEnv).map(normalize))
  const blocked = new Set(inheritedEnvToDelete.map(normalize))
  const filtered: Record<string, string> = {}
  const deletedKeys = new Set<string>(inheritedEnvToDelete)
  for (const [key, value] of Object.entries(sessionEnv)) {
    if (!isValidEnvironmentVariableName(key)) {
      continue
    }
    const normalized = normalize(key)
    if (shadowed.has(normalized)) {
      continue
    }
    if (blocked.has(normalized)) {
      deletedKeys.add(key)
      continue
    }
    filtered[key] = value
  }
  return {
    env: { ...filtered, ...agentEnv },
    inheritedEnvToDelete: [...deletedKeys]
  }
}

/** Merge project env, apply selected non-Codex CODEX_HOME, and seal the child process env. */
export async function sealStructuredLaunchChildAsync(input: {
  agent: string
  sessionId: string
  spawnToken: string
  env: Record<string, string>
  envDefaults?: Readonly<Record<string, string>>
  inheritedEnvToDelete: readonly string[]
  explicitLaunchEnv: Readonly<Record<string, string>>
  sessionEnv: Readonly<Record<string, string>> | null
  cliRuntimeCommand?: string
  prepareSelectedCodexHomeForChat?: () => Promise<string | null>
  logger?: Pick<StructuredAgentSessionLogger, 'warn'>
}): Promise<SealedStructuredSessionChild> {
  // Enforce scrubbed keys and Windows case precedence when project env merges after part().
  const { sessionEnv, env, inheritedEnvToDelete: deleted, explicitLaunchEnv: explicit } = input
  const merged = mergeSessionEnvironment(sessionEnv, env, deleted, process.platform, explicit)
  const unsetDefaults = Object.entries(input.envDefaults ?? {}).filter(
    ([name]) => readEnvironmentVariable(merged.env, name) === undefined
  )
  const withCodexHome = await withSelectedCodexHomeForOtherAgent({
    agent: input.agent,
    env: { ...merged.env, ...Object.fromEntries(unsetDefaults) },
    envBeforeSessionMerge: input.env,
    inheritedEnvToDelete: merged.inheritedEnvToDelete,
    explicitLaunchEnv: input.explicitLaunchEnv,
    sessionEnv: input.sessionEnv,
    prepareSelectedCodexHomeForChat: input.prepareSelectedCodexHomeForChat,
    onPreparationError: (error) => {
      input.logger?.warn('selected Codex account home could not be prepared for chat launch', {
        scope: 'structured-launch-codex-home',
        agent: input.agent,
        error
      })
    }
  })
  return sealStructuredSessionChildAsync({
    sessionId: input.sessionId,
    spawnToken: input.spawnToken,
    env: withCodexHome.env,
    inheritedEnvToDelete: withCodexHome.inheritedEnvToDelete,
    ...(input.cliRuntimeCommand ? { cliRuntimeCommand: input.cliRuntimeCommand } : {})
  })
}
