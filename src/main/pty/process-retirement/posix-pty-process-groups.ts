import { hasControllingTty } from '../../../shared/terminal/pty/native-process/posix-controlling-terminal'
import { IdlePtyTeardownRefusal, type PosixIdlePtyGuard } from './idle-pty-teardown-refusal'
import { recordSelfInitiatedTreeKill } from '../../crash-reporting/process-exits/self-initiated-tree-kill-log'
import {
  parseProcessRows,
  readLinuxProcessSessionId,
  readLinuxProcessSessionIdAsync,
  readPosixPtyProcessTable,
  readPosixPtyProcessTableSync
} from './posix-pty-process-table'

type PosixPtyGroupSignalDeps = {
  platform?: NodeJS.Platform
  currentPid?: number
  signalProcessGroup?: (pgid: number) => void
  signalProcess?: (pid: number, signal: NodeJS.Signals) => void
}

export type PosixPtyProcessGroupTerminationDeps = PosixPtyGroupSignalDeps & {
  readProcessTable?: () => string
  /** Linux session id of a pid, or null when unreadable. */
  readProcessSessionId?: (pid: number) => number | null
}

export type PosixPtyProcessGroupSignalDeps = PosixPtyGroupSignalDeps & {
  readProcessTable?: () => Promise<string>
  /** Linux session id of a pid, or null when unreadable. */
  readProcessSessionId?: (pid: number) => Promise<number | null>
  /** False once the root has exited; its pid and TTY may then belong to another terminal. */
  ownsRoot?: () => boolean
  idleGuard?: PosixIdlePtyGuard
  /** Sent to the root pid alone, e.g. SIGHUP so a shell still runs its exit hooks; the rest of its group gets the
   * sweep signal by pid, so a HUP-immune job sharing the shell's group cannot outlive the tab. */
  rootSignal?: NodeJS.Signals
}

type PosixPtyProcessGroupSelection = {
  /** Root group last. */
  groups: number[]
  rootGroupPids: number[]
}

export function isPosixPtyRootStopped(output: string, rootPid: number): boolean {
  return (
    parseProcessRows(output)
      .find((row) => row.pid === rootPid)
      ?.state?.startsWith('T') === true
  )
}

export function getPosixPtyProcessGroups(
  output: string,
  rootPid: number,
  currentPid = process.pid,
  readSessionId?: (pid: number) => number | null,
  idleShellPids?: ReadonlySet<number>
): PosixPtyProcessGroupSelection | null {
  const rows = parseProcessRows(output)
  const root = rows.find((row) => row.pid === rootPid)
  if (!root || !hasControllingTty(root.tty)) {
    return null
  }
  // A dev daemon may share the PTY; never group-signal Orca itself.
  if (rows.some((row) => row.pid === currentPid && row.tty === root.tty)) {
    return null
  }
  let members = rows.filter((row) => row.tty === root.tty)
  if (readSessionId) {
    // Container devpts numbers overlap: prove the root leads this session; setsid descendants no longer own its TTY (#16714).
    if (readSessionId(rootPid) !== rootPid) {
      return null
    }
    members = members.filter((row) => {
      const sessionId = readSessionId(row.pid)
      // An idle check can't exclude a member it couldn't read; that member could be live work.
      if (
        sessionId === null &&
        idleShellPids &&
        !idleShellPids.has(row.pid) &&
        !row.state?.startsWith('Z')
      ) {
        throw new IdlePtyTeardownRefusal('unverifiable')
      }
      return sessionId === rootPid
    })
  }
  const groups = new Set(members.map((row) => row.pgid))
  if (!groups.has(root.pgid)) {
    return null
  }
  if (
    idleShellPids &&
    members.some(({ pid, state }) => !idleShellPids.has(pid) && !state?.startsWith('Z'))
  ) {
    throw new IdlePtyTeardownRefusal('running_work')
  }
  if (idleShellPids && [...idleShellPids].some((pid) => !members.some((row) => row.pid === pid))) {
    throw new IdlePtyTeardownRefusal('unverifiable')
  }
  const sortedGroups = [...groups].sort((left, right) => {
    if (left === root.pgid) {
      return 1
    }
    if (right === root.pgid) {
      return -1
    }
    return left - right
  })
  return {
    groups: sortedGroups,
    rootGroupPids: members.filter((row) => row.pgid === root.pgid).map((row) => row.pid)
  }
}

function isProcessAlreadyGone(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ESRCH'
}

/** Force-kill every process group still attached to one POSIX PTY without blocking the event loop. */
export async function forceKillPosixPtyProcessGroups(
  rootPid: number,
  fallback: () => void,
  deps: PosixPtyProcessGroupSignalDeps = {}
): Promise<void> {
  await signalPosixPtyProcessGroups(rootPid, 'SIGKILL', fallback, deps)
}

/** Blocking variant for synchronous in-process teardown such as app quit. */
export function forceKillPosixPtyProcessGroupsSync(
  rootPid: number,
  fallback: () => void,
  deps: PosixPtyProcessGroupTerminationDeps = {}
): void {
  signalPosixPtyProcessGroupsSync(rootPid, 'SIGKILL', fallback, deps)
}

/** Signal every process group proven to belong to one POSIX PTY. */
/** Resolves true once the signal was delivered; false when the PTY was gone or no longer its own.
 *  A fallback returning false (it could not signal the root) also resolves false. */
export async function signalPosixPtyProcessGroups(
  rootPid: number,
  signal: NodeJS.Signals,
  fallback: () => boolean | void,
  deps: PosixPtyProcessGroupSignalDeps = {}
): Promise<boolean> {
  const platform = deps.platform ?? process.platform
  if (platform === 'win32') {
    return fallback() !== false
  }
  let selection: PosixPtyProcessGroupSelection | null
  try {
    const table = await (deps.readProcessTable ?? (() => readPosixPtyProcessTable(rootPid)))()
    const readSessionId =
      deps.readProcessSessionId ??
      (platform === 'linux' ? readLinuxProcessSessionIdAsync : undefined)
    selection = getPosixPtyProcessGroups(
      table,
      rootPid,
      deps.currentPid ?? process.pid,
      readSessionId ? await readSessionIds(table, rootPid, readSessionId) : undefined,
      deps.idleGuard?.shellPids
    )
  } catch (error) {
    if (error instanceof IdlePtyTeardownRefusal) {
      throw error
    }
    selection = null
  }
  if (deps.ownsRoot && !deps.ownsRoot()) {
    return false
  }
  if (deps.idleGuard && !selection) {
    throw new IdlePtyTeardownRefusal('unverifiable')
  }
  deps.idleGuard?.verifyIdle()
  return deliverPosixPtyGroupSignal(rootPid, selection, signal, fallback, deps)
}

function signalPosixPtyProcessGroupsSync(
  rootPid: number,
  signal: NodeJS.Signals,
  fallback: () => void,
  deps: PosixPtyProcessGroupTerminationDeps = {}
): void {
  const platform = deps.platform ?? process.platform
  if (platform === 'win32') {
    fallback()
    return
  }
  let selection: PosixPtyProcessGroupSelection | null
  try {
    selection = getPosixPtyProcessGroups(
      (deps.readProcessTable ?? (() => readPosixPtyProcessTableSync(rootPid)))(),
      rootPid,
      deps.currentPid ?? process.pid,
      deps.readProcessSessionId ?? (platform === 'linux' ? readLinuxProcessSessionId : undefined)
    )
  } catch {
    selection = null
  }
  deliverPosixPtyGroupSignal(rootPid, selection, signal, fallback, deps)
}

/** Prefetch session ids for the root's terminal so group selection stays synchronous. */
async function readSessionIds(
  table: string,
  rootPid: number,
  readSessionId: (pid: number) => Promise<number | null>
): Promise<(pid: number) => number | null> {
  const rows = parseProcessRows(table)
  const rootTty = rows.find((row) => row.pid === rootPid)?.tty
  // The root's own row carries rootTty, so an absent root reads nothing.
  const pids = rows.filter((row) => rootTty !== undefined && row.tty === rootTty)
  const sessions = new Map(
    await Promise.all(pids.map(async ({ pid }) => [pid, await readSessionId(pid)] as const))
  )
  return (pid) => sessions.get(pid) ?? null
}

function deliverPosixPtyGroupSignal(
  rootPid: number,
  selection: PosixPtyProcessGroupSelection | null,
  signal: NodeJS.Signals,
  fallback: () => boolean | void,
  deps: PosixPtyGroupSignalDeps & Pick<PosixPtyProcessGroupSignalDeps, 'rootSignal'>
): boolean {
  if (!selection || selection.groups.length === 0) {
    return fallback() !== false
  }
  const { groups } = selection
  // A root signal targets the root pid alone, so its group is signalled member by member instead of by killpg.
  if (deps.rootSignal) {
    groups.pop()
  }
  if (signal === 'SIGSTOP') {
    // Stop the shell before its jobs so it cannot treat their suspension as completion.
    groups.unshift(...groups.splice(-1))
  }

  const signalProcessGroup =
    deps.signalProcessGroup ?? ((pgid: number) => process.kill(-pgid, signal))
  let firstError: unknown
  for (const pgid of groups) {
    try {
      signalProcessGroup(pgid)
    } catch (error) {
      if (signal === 'SIGSTOP' && pgid === groups[0]) {
        if (isProcessAlreadyGone(error)) {
          return false
        }
        throw error
      }
      // Exit callbacks may reap captured groups before killpg; ESRCH already proves them gone.
      if (!isProcessAlreadyGone(error) && firstError === undefined) {
        firstError = error
      }
      continue
    }
    // Keep breadcrumbs outside the kill catch so diagnostic errors cannot be classified as signal failures.
    if (signal === 'SIGKILL') {
      recordSelfInitiatedTreeKill({
        pid: pgid,
        site: 'posix-pty-process-group-sweep',
        scope: 'posix-process-group'
      })
    }
  }
  if (deps.rootSignal) {
    // Always hang up the root even if a detached group failed, or the shell never saves its history.
    const rootGroupError = signalRootGroupMembers(
      rootPid,
      selection.rootGroupPids,
      signal,
      deps.rootSignal,
      deps
    )
    firstError ??= rootGroupError
  }
  if (firstError !== undefined) {
    throw firstError
  }
  return true
}

/** Returns the first failure other than an already-exited member. */
function signalRootGroupMembers(
  rootPid: number,
  rootGroupPids: number[],
  signal: NodeJS.Signals,
  rootSignal: NodeJS.Signals,
  deps: PosixPtyGroupSignalDeps
): unknown {
  const signalProcess =
    deps.signalProcess ?? ((pid: number, sig: NodeJS.Signals) => process.kill(pid, sig))
  const targets = [
    ...rootGroupPids.filter((pid) => pid !== rootPid).map((pid) => [pid, signal] as const),
    [rootPid, rootSignal] as const
  ]
  let firstError: unknown
  for (const [pid, pidSignal] of targets) {
    try {
      signalProcess(pid, pidSignal)
    } catch (error) {
      if (!isProcessAlreadyGone(error) && firstError === undefined) {
        firstError = error
      }
    }
  }
  return firstError
}
