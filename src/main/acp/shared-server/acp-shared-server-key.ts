// Deterministic launch identity for a shared ACP server: chats share a process only when binary,
// version/mtime generation, launch flags, auth/account selection, and shared environment match.
import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute } from 'node:path'
import {
  CALLER_IDENTITY_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'

const PER_CHAT_ENV_KEYS: readonly string[] = [
  ...CALLER_IDENTITY_ENV,
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
]

export type AcpSharedServerSpec = {
  key: string
  launch: ProviderProcessLaunch
}

async function binaryGeneration(
  command: string,
  args: readonly string[],
  version: string | undefined
): Promise<unknown[]> {
  const paths = [command, ...args].filter((part) => isAbsolute(part))
  const mtimes = await Promise.all(
    paths.map(async (path) => {
      try {
        return (await stat(path)).mtimeMs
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
  version?: string
  accountKey?: string
  authSignature?: string
  resolveCwd?: (input: {
    cwd: string
    env: Readonly<Record<string, string | undefined>>
  }) => Promise<string> | string
}): Promise<AcpSharedServerSpec> {
  const { launch } = input
  const [generation, cwd] = await Promise.all([
    binaryGeneration(launch.command, launch.args, input.version),
    sharedServerCwd(launch, input.resolveCwd)
  ])
  const env: Record<string, string> = { ...launch.env }
  for (const key of PER_CHAT_ENV_KEYS) {
    delete env[key]
  }
  const envToDelete = [...new Set([...(launch.envToDelete ?? []), ...PER_CHAT_ENV_KEYS])].sort()
  const sortedEnv = Object.entries(env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const key = createHash('sha256')
    .update(
      JSON.stringify({
        command: launch.command,
        generation,
        args: launch.args,
        cwd,
        env: sortedEnv,
        envToDelete,
        accountKey: input.accountKey ?? null,
        authSignature: input.authSignature ?? null
      })
    )
    .digest('hex')
  return {
    key,
    launch: {
      command: launch.command,
      args: [...launch.args],
      cwd,
      env,
      envToDelete
    }
  }
}
