/** The user's "Set aside old server files" connect: its launch flag, its refusals, and who is offered it. */
import type { WslHostCopyParams } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import {
  wslHostStatusDetailText,
  type WslHostCodedText,
  type WslHostStatusDetailCode
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { orcadLaunchBlockedCause } from '../../managed-server/activation/orcad-launch-blocked'
import { ORCAD_LAUNCH_BLOCKED_FOLDER_KEY } from '../../managed-server/install/orcad-loopback-owner-gone-script'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'

/** Every launch of this one deploy may set the last server's files aside, under the guard's lock. */
export function withLeftoversSetAside<T extends OrcadHostTransport>(
  conn: T,
  { setAsideLeftovers }: { setAsideLeftovers?: boolean }
): T {
  return setAsideLeftovers ? Object.create(conn, { orcadSetAsideLeftovers: { value: true } }) : conn
}

/** A set-aside connect the guard refused; `cause` keeps the refusal for retry ladders. */
export class WslSetAsideRefusedError extends Error {
  constructor(
    readonly coded: WslHostCodedText,
    cause: unknown
  ) {
    super(coded.text, { cause })
    this.name = 'WslSetAsideRefusedError'
  }
}

/** Orca couldn't tell whether an earlier server stopped (or a set-aside try said why): offer the button. */
export function offersSetAsideLeftovers(error: unknown): boolean {
  return (
    error instanceof WslSetAsideRefusedError ||
    /^[FU]:UNKNOWN(:|$)/u.test(orcadLaunchBlockedCause(error)?.reason ?? '')
  )
}

/** A set-aside connect's failure in words the user can act on; any other failure is unchanged. */
export function toSetAsideRefusal(error: unknown, distro: string): unknown {
  const reason = orcadLaunchBlockedCause(error)?.reason
  const copy = reason === undefined ? null : refusalCopy(reason, error)
  return copy
    ? new WslSetAsideRefusedError(
        wslHostStatusDetailText(copy.code, { distro, ...copy.params }),
        error
      )
    : error
}

type RefusalCopy = { code: WslHostStatusDetailCode; params?: WslHostCopyParams }

const PORT_CODES: Record<string, WslHostStatusDetailCode> = {
  here: 'setAsidePortHere',
  other: 'setAsidePortOtherDistro'
}
const CHECK_CODES: Record<string, WslHostStatusDetailCode> = {
  network: 'setAsideNoNetworkList',
  processes: 'setAsideNoProcessList',
  container: 'setAsideContainer',
  unanswered: 'setAsideUnanswered',
  move: 'setAsideMoveFailed'
}

function refusalCopy(reason: string, error: unknown): RefusalCopy | null {
  const [prefix, kind, detail = '', where = ''] = reason.split(':')
  if (prefix === 'HELD') {
    const folder = kind === 'D' ? refusedFolder(error) : null
    if (folder) {
      return { code: 'setAsideOtherDisk', params: { folder } }
    }
    if (kind === 'S') {
      return { code: 'setAsideServerRunning', params: { pid: Number(detail) } }
    }
    if (kind === 'P') {
      return { code: PORT_CODES[where] ?? 'setAsidePortInUse', params: { port: Number(detail) } }
    }
    return { code: (kind === 'X' && CHECK_CODES[detail]) || 'setAsideUnfinished' }
  }
  if (prefix !== 'U' && prefix !== 'F') {
    // Another start holding the lock, or a process check, already says what to do.
    return null
  }
  return { code: kind === 'UNKNOWN' ? 'setAsideUnfinished' : 'setAsideHolderUnproven' }
}

function refusedFolder(error: unknown): string | null {
  const key = `${ORCAD_LAUNCH_BLOCKED_FOLDER_KEY}=`
  for (
    let current = error, depth = 0;
    current instanceof Error && depth < 8;
    depth += 1, current = current.cause
  ) {
    if (isSshCommandExitError(current)) {
      const line = current.stdout.split(/\r?\n/u).find((entry) => entry.startsWith(key))
      return line?.slice(key.length).trim() || null
    }
  }
  return null
}
