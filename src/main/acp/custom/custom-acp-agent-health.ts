// Starts a custom ACP agent on its own to check it answers, read how it signs in, and sign it in.

import { createHash } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAcpAgentConnection } from '../process/acp-agent-connection'
import { ORCA_ACP_CLIENT_INFO } from '../launch/acp-client-info'
import { resolveAcpLaunchCommandAsync } from '../launch/acp-launch-command'
import type { AcpLaunchGate } from '../launch/acp-launch-gate'
import { customAcpLaunchGate, customAcpLaunchSpec } from './custom-acp-launch-spec'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { STRUCTURED_CHILD_ENV_TO_DELETE } from '../../runtime/agent-session/environment/structured-session-child-env'
import { AcpAuthRequiredError } from '../transport/acp-errors'
import type { AuthMethod } from '../generated/acp-protocol.generated'
import {
  isValidCustomAcpEnvName,
  normalizeCustomAcpAgents,
  type CustomAcpAgent,
  type CustomAcpAgentId
} from '../../../shared/agent-launch/custom-acp/custom-acp-agent'
import type {
  CustomAcpAgentHealth,
  CustomAcpAuthMethod
} from '../../../shared/agent-launch/custom-acp/custom-acp-agent-health'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { buildShellCommandFromArgv } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { quotePowerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../../runtime/agent-session/launch/structured-agent-launch-support'

const ANSWER_MS = 60_000
// Sign-in may wait on a person finishing it in a browser.
const SIGN_IN_MS = 5 * 60_000

// Each result keeps the launch it checked, so a sign-in chosen from it runs only on that launch.
const lastHealth = new Map<CustomAcpAgentId, { health: CustomAcpAgentHealth; launch: string }>()
let lastCheckedAt = 0

/** Unique and increasing, so two checks begun in the same millisecond still order. */
function nextCheckedAt(): number {
  lastCheckedAt = Math.max(Date.now(), lastCheckedAt + 1)
  return lastCheckedAt
}

/** A check that started earlier never replaces a later one's result. */
function rememberHealth(health: CustomAcpAgentHealth, launch: string): void {
  const current = lastHealth.get(health.agent)
  if (!current || current.health.checkedAt <= health.checkedAt) {
    lastHealth.set(health.agent, { health, launch })
  }
}

/** Everything the agent runs with, and the gate's setup changes so a same-path reinstall counts. */
function launchIdentity(
  generation: number,
  launch: { command: string; prefixArgs: string[] },
  args: string[],
  env: Record<string, string>
): string {
  const entries = Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash('sha256')
    .update(JSON.stringify([generation, launch.command, launch.prefixArgs, args, entries]))
    .digest('hex')
}

export function lastCustomAcpAgentHealth(agent: CustomAcpAgentId): CustomAcpAgentHealth | null {
  return lastHealth.get(agent)?.health ?? null
}

/** The sign-in a person picked from the check at `checkedAt`. */
export type CustomAcpSignInChoice = { methodId: string; checkedAt: number }

/** The sign-in as this host's terminal runs it: PowerShell on Windows, a POSIX shell elsewhere. */
function terminalCommandLine(
  shell: 'powershell' | 'posix',
  command: string,
  args: string[],
  env: Record<string, string>
): string {
  const run = buildShellCommandFromArgv([command, ...args], shell)
  const entries = Object.entries(env)
  if (entries.length === 0) {
    return run
  }
  if (shell === 'powershell') {
    // $env: is the whole shell's, so the prior values come back once the sign-in ends.
    const saves = entries.map(([name], i) => `$orcaPrior${i} = $env:${name}`)
    const sets = entries.map(([name, value]) => `$env:${name} = ${quotePowerShellLiteral(value)}`)
    const restores = entries.map(([name], i) => `$env:${name} = $orcaPrior${i}`)
    return `${[...saves, ...sets].join('; ')}; try { ${run} } finally { ${restores.join('; ')} }`
  }
  const assignments = entries.map(([name, value]) => `${name}=${value}`)
  return `env ${buildShellCommandFromArgv([...assignments, command, ...args], shell)}`
}

/** The agent's own launch with the method's additions, so the shown sign-in runs as the check did. */
function authMethod(
  method: AuthMethod,
  launch: { command: string; prefixArgs: string[] },
  agent: Pick<CustomAcpAgent, 'args' | 'env'>
): CustomAcpAuthMethod {
  const { command } = launch
  const raw: Record<string, unknown> = method
  let terminal: CustomAcpAuthMethod['terminal']
  if (raw.type === 'terminal') {
    const own = Array.isArray(raw.args) ? raw.args.filter((arg) => typeof arg === 'string') : []
    const args = [...launch.prefixArgs, ...agent.args, ...own]
    // Names enter shell syntax, so only plain identifiers are kept.
    const env = overlayEnvironmentVariables(
      agent.env,
      Object.fromEntries(
        Object.entries(raw.env && typeof raw.env === 'object' ? raw.env : {}).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === 'string' && isValidCustomAcpEnvName(entry[0])
        )
      ),
      process.platform
    )
    const shell = process.platform === 'win32' ? 'powershell' : 'posix'
    terminal = {
      command,
      args,
      env,
      shell,
      commandLine: terminalCommandLine(shell, command, args, env)
    }
  }
  return {
    id: method.id,
    name: method.name,
    ...(method.description ? { description: method.description } : {}),
    ...(terminal ? { terminal } : {})
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Starts the agent, answers `initialize`, signs in with `signIn` when given, then opens a session
 *  in an empty private folder to learn whether it is signed in. */
export async function checkCustomAcpAgent(
  agentId: CustomAcpAgentId,
  settings: LaunchEnvironmentSettings & { customAcpAgents?: unknown },
  signIn?: CustomAcpSignInChoice
): Promise<CustomAcpAgentHealth> {
  const agent = normalizeCustomAcpAgents(settings.customAcpAgents).find(({ id }) => id === agentId)
  if (!agent) {
    throw new Error('That agent is no longer defined on this host.')
  }
  // A removal refuses a check, or stops it and waits for its process, before it deletes the build.
  const gate = customAcpLaunchGate(agentId, agent.name)
  const entered = gate.enter(undefined)
  try {
    return await checkEntered(agent, settings, gate, entered.signal, signIn)
  } finally {
    entered.leave()
  }
}

async function checkEntered(
  agent: CustomAcpAgent,
  settings: LaunchEnvironmentSettings,
  gate: AcpLaunchGate,
  stopped: AbortSignal,
  signIn: CustomAcpSignInChoice | undefined
): Promise<CustomAcpAgentHealth> {
  const agentId = agent.id
  // Read once entered: a setup change from here on stops this check.
  const generation = gate.generation
  const health: CustomAcpAgentHealth = {
    agent: agentId,
    checkedAt: nextCheckedAt(),
    spawned: false,
    initialized: false,
    authMethods: [],
    auth: 'unknown'
  }
  let launchKey = ''
  const failed = (error: unknown): CustomAcpAgentHealth => {
    health.error = errorText(error)
    rememberHealth(health, launchKey)
    return health
  }
  let env: Record<string, string>
  let launch: { command: string; prefixArgs: string[] }
  try {
    env = overlayEnvironmentVariables(
      await resolveHostStructuredAgentLaunchEnvironment(agentId, settings),
      agent.env,
      process.platform
    )
    // Found the way a chat finds it: PATH, Windows shims and WSL paths included.
    launch = await resolveAcpLaunchCommandAsync(customAcpLaunchSpec(agent), env, {
      commandSettings: settings,
      dataDirectory: getProfileUserDataPath()
    })
  } catch (error) {
    return failed(error)
  }
  launchKey = launchIdentity(generation, launch, agent.args, env)
  const shown = signIn && lastHealth.get(agentId)
  if (signIn && (shown?.health.checkedAt !== signIn.checkedAt || shown.launch !== launchKey)) {
    // Not recorded as a failure: the check the person saw stays the one shown.
    throw new Error('The agent changed since its sign-ins were shown. Check it again.')
  }
  let cwd: string | undefined
  let connection: ReturnType<typeof createAcpAgentConnection>
  try {
    cwd = await mkdtemp(join(tmpdir(), 'orca-acp-check-'))
    stopped.throwIfAborted()
    // Spawn throws synchronously on values such as a NUL in an argument.
    connection = createAcpAgentConnection(
      {
        command: launch.command,
        args: [...launch.prefixArgs, ...agent.args],
        cwd,
        env,
        envToDelete: STRUCTURED_CHILD_ENV_TO_DELETE
      },
      { clientInfo: ORCA_ACP_CLIENT_INFO }
    )
    gate.retain(connection)
  } catch (error) {
    if (cwd) {
      await removeTree(cwd).catch(() => undefined)
    }
    return failed(error)
  }
  const answered = <T>(work: Promise<T>, ms: number): Promise<T> =>
    waitForPromiseWithSignal(work, AbortSignal.any([stopped, AbortSignal.timeout(ms)]))
  try {
    await connection.spawned
    health.spawned = connection.pid !== undefined
    const initialized = await answered(connection.initialize(), ANSWER_MS)
    health.initialized = true
    const info = initialized.agentInfo
    if (info) {
      health.agentInfo = {
        name: info.title ?? info.name,
        ...(info.version && { version: info.version })
      }
    }
    health.authMethods = (initialized.authMethods ?? []).map((method) =>
      authMethod(method, launch, agent)
    )
    if (signIn) {
      // The agent may have been changed since its sign-ins were shown; only one it offers now runs.
      if (!health.authMethods.some(({ id }) => id === signIn.methodId)) {
        throw new Error('The agent no longer offers that sign-in. Check it again.')
      }
      await answered(connection.authenticate(signIn.methodId), SIGN_IN_MS)
    }
    await answered(connection.start({ cwd, mcpServers: [] }), ANSWER_MS)
    health.auth = 'signed-in'
  } catch (error) {
    if (error instanceof AcpAuthRequiredError) {
      health.auth = 'needs-sign-in'
    } else {
      health.error = errorText(error)
    }
  } finally {
    // The folder goes only once the agent is gone; an unconfirmed close leaves it to a live process.
    void connection
      .close()
      .catch(() => false)
      .then((gone) => (gone ? removeTree(cwd) : undefined))
      .catch(() => undefined)
  }
  rememberHealth(health, launchKey)
  return health
}
