import type { AgentChatPermissionChoice } from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { readProcessCommandLine } from '../../daemon/endpoint/identity/daemon-process-inspection'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { acpLaunchPermission } from '../launch/acp-launch-permission-modes'

type Spec = Pick<AcpLaunchSpec, 'permissionModeConfig' | 'args'>

const FULL_ACCESS_NOTE = 'full-access'
const ASK_NOTE = 'ask'

const TOOLS_KEY = ' tools='
const ACCOUNT = ' account='
const AUTH = ' auth='
/** A launch on a login no saved account names (another home, a key). */
const NO_SAVED_ACCOUNT = '-'

/** What the spawning app tells the daemon about its launch, read back at a reattach: its access;
 *  for an agent whose launches record a saved account, the one it launched on (null: a login no
 *  saved account names); a digest of the sign-in settings it launched with; and the key of the MCP servers Orca gave it (`AcpStructuredLaunch.toolsKey`),
 *  last. */
export function acpLaunchNote(
  fullAccess: boolean,
  toolsKey = '',
  extra: { account?: string | null; auth?: string } = {}
): string {
  const account =
    extra.account === undefined ? '' : `${ACCOUNT}${extra.account ?? NO_SAVED_ACCOUNT}`
  const auth = extra.auth === undefined ? '' : `${AUTH}${extra.auth}`
  return `${fullAccess ? FULL_ACCESS_NOTE : ASK_NOTE}${account}${auth}${TOOLS_KEY}${toolsKey}`
}

/** The kept agent signed in another way than this launch would (its saved key or project
 *  changed while Orca was closed), so only a fresh agent uses the current one. */
export function acpKeptAuthDiffers(note: string | undefined, auth: string | undefined): boolean {
  return (noteField(note, AUTH) ?? undefined) !== auth
}

function noteField(note: string | undefined, field: string): string | null {
  const at = note?.indexOf(field) ?? -1
  return note !== undefined && at !== -1 ? note.slice(at + field.length).split(' ')[0] : null
}

/** The saved account a kept agent launched on ('' when none was selected; null: a login no saved
 *  account names). A note that doesn't say counts as another account than any: its exit puts the
 *  selected login back and its chat moves at the next send. */
export function acpKeptLaunchAccount(note: string | undefined): string | null {
  const account = noteField(note, ACCOUNT)
  return account === NO_SAVED_ACCOUNT ? null : (account ?? 'unsaid')
}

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

/** Whether the kept process's own arguments grant full access; null when arguments can't carry it.
 *  Read from the note its app left, else (a relay an older build spawned) from its command line;
 *  an unreadable one counts as granted, so a chat that says Ask never runs unprompted. */
async function keptLaunchFullAccess(
  spec: Spec,
  pid: number,
  note: string | undefined,
  readCommandLine: (pid: number) => Promise<string | undefined>
): Promise<boolean | null> {
  const plain = new Set(spec.args({ fullAccess: false, pluginDirs: [] }))
  const flags = spec.args({ fullAccess: true, pluginDirs: [] }).filter((arg) => !plain.has(arg))
  if (flags.length === 0) {
    return null
  }
  const access = note?.split(' ')[0]
  if (access === FULL_ACCESS_NOTE || access === ASK_NOTE) {
    return access === FULL_ACCESS_NOTE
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
  return kept === null || kept === launch.fullAccess
    ? acpLaunchPermission(spec, launch.fullAccess, permission)
    : acpLaunchPermission(spec, kept, kept ? 'full-access' : permission)
}
