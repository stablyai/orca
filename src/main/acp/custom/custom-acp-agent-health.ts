// Starts a custom ACP agent on its own to check it answers, read how it signs in, and sign it in.

import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAcpAgentConnection } from '../process/acp-agent-connection'
import { ORCA_ACP_CLIENT_INFO } from '../launch/acp-client-info'
import { resolveAcpLaunchCommandAsync } from '../launch/acp-launch-command'
import { customAcpLaunchSpec } from './custom-acp-launch-spec'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { STRUCTURED_CHILD_ENV_TO_DELETE } from '../../runtime/agent-session/environment/structured-session-child-env'
import { AcpAuthRequiredError } from '../transport/acp-errors'
import type { AuthMethod } from '../generated/acp-protocol.generated'
import {
  normalizeCustomAcpAgents,
  type CustomAcpAgentId
} from '../../../shared/agent-launch/custom-acp/custom-acp-agent'
import type {
  CustomAcpAgentHealth,
  CustomAcpAuthMethod
} from '../../../shared/agent-launch/custom-acp/custom-acp-agent-health'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../../runtime/agent-session/launch/structured-agent-launch-support'

const ANSWER_MS = 60_000
// Sign-in may wait on a person finishing it in a browser.
const SIGN_IN_MS = 5 * 60_000

const lastHealth = new Map<CustomAcpAgentId, CustomAcpAgentHealth>()

export function lastCustomAcpAgentHealth(agent: CustomAcpAgentId): CustomAcpAgentHealth | null {
  return lastHealth.get(agent) ?? null
}

function authMethod(method: AuthMethod, command: string): CustomAcpAuthMethod {
  const raw: Record<string, unknown> = method
  const terminal =
    raw.type === 'terminal'
      ? {
          command,
          args: Array.isArray(raw.args) ? raw.args.filter((arg) => typeof arg === 'string') : [],
          env: Object.fromEntries(
            Object.entries(raw.env && typeof raw.env === 'object' ? raw.env : {}).filter(
              (entry): entry is [string, string] => typeof entry[1] === 'string'
            )
          )
        }
      : undefined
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
  signIn?: string
): Promise<CustomAcpAgentHealth> {
  const agent = normalizeCustomAcpAgents(settings.customAcpAgents).find(({ id }) => id === agentId)
  if (!agent) {
    throw new Error('That agent is no longer defined on this host.')
  }
  const health: CustomAcpAgentHealth = {
    agent: agentId,
    checkedAt: Date.now(),
    spawned: false,
    initialized: false,
    authMethods: [],
    auth: 'unknown'
  }
  const env = overlayEnvironmentVariables(
    await resolveHostStructuredAgentLaunchEnvironment(agentId, settings),
    agent.env,
    process.platform
  )
  let launch: { command: string; prefixArgs: string[] }
  try {
    // Found the way a chat finds it: PATH, Windows shims and WSL paths included.
    launch = await resolveAcpLaunchCommandAsync(customAcpLaunchSpec(agent), env, {
      commandSettings: settings,
      dataDirectory: getProfileUserDataPath()
    })
  } catch (error) {
    health.error = errorText(error)
    lastHealth.set(agentId, health)
    return health
  }
  const cwd = await mkdtemp(join(tmpdir(), 'orca-acp-check-'))
  const connection = createAcpAgentConnection(
    {
      command: launch.command,
      args: [...launch.prefixArgs, ...agent.args],
      cwd,
      env,
      envToDelete: STRUCTURED_CHILD_ENV_TO_DELETE
    },
    { clientInfo: ORCA_ACP_CLIENT_INFO }
  )
  const answered = <T>(work: Promise<T>, ms: number): Promise<T> =>
    waitForPromiseWithSignal(work, AbortSignal.timeout(ms))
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
      authMethod(method, agent.command)
    )
    if (signIn) {
      await answered(connection.authenticate(signIn), SIGN_IN_MS)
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
    // The folder goes once the agent is gone, so a slow exit never holds it open on Windows.
    void connection
      .close()
      .catch(() => false)
      .then(() => removeTree(cwd))
      .catch(() => undefined)
  }
  lastHealth.set(agentId, health)
  return health
}
