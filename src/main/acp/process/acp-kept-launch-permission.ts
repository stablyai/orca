import type { AgentChatPermissionChoice } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { readProcessCommandLine } from '../../daemon/endpoint/identity/daemon-process-inspection'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpLaunchGrantArgs, acpLaunchPermission } from '../launch/acp-launch-permission-modes'

type Spec = Pick<AcpLaunchSpec, 'permissionModeConfig' | 'args' | 'fullAccessEnv'>

const FULL_ACCESS_NOTE = 'full-access'
const ASK_NOTE = 'ask'

export type AcpRelayLaunchGrant = 'full-access-env' | 'full-access-args'

const TOOLS_KEY = ' tools='

/** What the spawning app tells the daemon about its launch, read back at a reattach: its access,
 *  and the key of the MCP servers Orca gave it (`AcpStructuredLaunch.toolsKey`). */
export const acpLaunchNote = (
  fullAccess: boolean,
  toolsKey = '',
  grant?: AcpRelayLaunchGrant
): string => `${fullAccess ? (grant ?? FULL_ACCESS_NOTE) : ASK_NOTE}${TOOLS_KEY}${toolsKey}`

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
 *  Read from the note its app left, else (a relay an older build spawned) from its command line
 *  (an unreadable one counts as granted, so a chat that says Ask never runs unprompted);
 *  an env-only grant is read from the note alone. */
async function keptLaunchFullAccess(
  spec: Spec,
  pid: number,
  note: string | undefined,
  readCommandLine: (pid: number) => Promise<string | undefined>
): Promise<boolean | null> {
  const flags = acpLaunchGrantArgs(spec)
  const hasEnvGrant = spec.fullAccessEnv !== undefined
  if (flags.length === 0 && !hasEnvGrant) {
    return null
  }
  const access = note?.split(TOOLS_KEY)[0]
  if (flags.length === 0) {
    return access === 'full-access-env'
  }
  if (access === 'full-access-args' || access === 'full-access-env') {
    return true
  }
  if (access === FULL_ACCESS_NOTE) {
    // A legacy selector-only launch could set Full access while keeping the sandbox.
    return !spec.permissionModeConfig?.fullAccessAtLaunch
  }
  if (access === ASK_NOTE) {
    return false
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
        readCommandLine
      )
    : null
  const permission = acquire.permissionMode
  const downgraded =
    permission === 'own' ||
    (permission === 'full-access' &&
      (spec.fullAccessEnv !== undefined || spec.permissionModeConfig?.fullAccessAtLaunch))
      ? 'ask'
      : permission
  return kept === null || kept === launch.fullAccess
    ? acpLaunchPermission(spec, launch.fullAccess, permission)
    : acpLaunchPermission(spec, kept, kept ? 'full-access' : downgraded)
}
