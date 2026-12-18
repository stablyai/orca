import type { AgentChatPermissionChoice } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { readProcessCommandLine } from '../../daemon/endpoint/identity/daemon-process-inspection'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import {
  acpLaunchGrantArgs,
  acpLaunchGrantEnvKeys,
  acpLaunchPermission
} from '../launch/acp-launch-permission-modes'

type Spec = Pick<AcpLaunchSpec, 'permissionModeConfig' | 'args' | 'fullAccessEnv'>

const FULL_ACCESS_NOTE = 'full-access'
const FULL_ACCESS_ENV_NOTE = 'full-access-env'
const ASK_NOTE = 'ask'

const TOOLS_KEY = ' tools='

/** What the spawning app tells the daemon about its launch, read back at a reattach: its access,
 *  and the key of the MCP servers Orca gave it (`AcpStructuredLaunch.toolsKey`). */
export const acpLaunchNote = (fullAccess: boolean, toolsKey = '', envGrant = false): string =>
  `${fullAccess ? (envGrant ? FULL_ACCESS_ENV_NOTE : FULL_ACCESS_NOTE) : ASK_NOTE}${TOOLS_KEY}${toolsKey}`

/** The kept agent was launched with other MCP servers than this launch's (or by a build that
 *  didn't say), so only a fresh agent has this launch's tools. */
export function acpKeptToolsDiffer(
  note: string | undefined,
  toolsKey: string | undefined
): boolean {
  if (toolsKey === undefined) {
    return false
  }
  const at = note?.indexOf(TOOLS_KEY) ?? -1
  const kept = note !== undefined && at !== -1 ? note.slice(at + TOOLS_KEY.length) : null
  return kept !== toolsKey
}

/** Whether the kept process's launch args or env grant full access; null when neither carries it.
 *  Read from the note its app left, else (a relay an older build spawned) from its command line;
 *  env-only specs require `full-access-env` and fail closed on unannotated relays. */
async function keptLaunchFullAccess(
  spec: Spec,
  pid: number,
  note: string | undefined,
  readCommandLine: (pid: number) => Promise<string | undefined>,
  launchFullAccess: boolean
): Promise<boolean | null> {
  const flags = acpLaunchGrantArgs(spec)
  const hasEnvGrant = acpLaunchGrantEnvKeys(spec).length > 0
  if (flags.length === 0 && !hasEnvGrant) {
    return null
  }
  const access = note?.split(TOOLS_KEY)[0]
  if (hasEnvGrant) {
    if (access === FULL_ACCESS_ENV_NOTE) {
      return true
    }
    if (access === ASK_NOTE || access === FULL_ACCESS_NOTE) {
      return false
    }
    if (flags.length === 0) {
      return !launchFullAccess
    }
  } else {
    if (access === FULL_ACCESS_NOTE || access === FULL_ACCESS_ENV_NOTE) {
      return true
    }
    if (access === ASK_NOTE) {
      return false
    }
  }
  const commandLine = await readCommandLine(pid).catch(() => undefined)
  if (commandLine === undefined) {
    return true
  }
  const args = new Set(commandLine.split(/[\0\s]+/))
  return flags.every((flag) => args.has(flag))
}

/**
 * A launch's permission facts. A kept agent runs with the arguments of the app that started it,
 * not this launch's: full access they granted stays until a restart takes it away, so it is what
 * the chat reports running, and a chat now in another mode restarts it at its next send.
 */
export async function keptAcpLaunchPermission(
  spec: Spec,
  relayed: {
    reattached: boolean
    child: { pid: number; attachResult?: { launchNote?: string } | null }
  } | null,
  launch: { fullAccess: boolean },
  acquire: { permissionMode?: AgentChatPermissionChoice },
  readCommandLine = (pid: number) => readProcessCommandLine(pid, process.platform)
) {
  const kept = relayed?.reattached
    ? await keptLaunchFullAccess(
        spec,
        relayed.child.pid,
        relayed.child.attachResult?.launchNote,
        readCommandLine,
        launch.fullAccess
      )
    : null
  const permission = acquire.permissionMode
  const downgraded =
    permission === 'own' || (permission === 'full-access' && acpLaunchGrantEnvKeys(spec).length > 0)
      ? 'ask'
      : permission
  return kept === null || kept === launch.fullAccess
    ? acpLaunchPermission(spec, launch.fullAccess, permission)
    : acpLaunchPermission(spec, kept, kept ? 'full-access' : downgraded)
}
