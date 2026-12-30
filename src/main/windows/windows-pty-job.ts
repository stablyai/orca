import { win32 } from 'node:path'
import { parseWindowsCommandLine } from '@orca/process-host/windows-command-line'
import { argvRequestsBackgroundOpen } from '#shared/app-lifecycle/launch/background-open-argv'
import { isCodexManagedDaemonCommand } from '../pty/process-retirement/pty-shell-job-preservation'
import { readWindowsProcessTableFresh } from './windows-process-table'
import type { IPty } from 'node-pty'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  windowsProcessDescendants,
  terminateWindowsProcessTreeMembers
} from './windows-process-tree-identity'
import { isBunStandaloneRuntime } from '../../shared/runtime/bun-compiled-executable'
import { installSiblingRequire } from '../../shared/runtime/install-sibling-require'
import { recordSelfInitiatedTreeKill } from '../crash-reporting/process-exits/self-initiated-tree-kill-log'
import { hasActiveRustPtyHostClient } from '../pty/rust-pty-host/pty-backend'
import {
  assignHostProcessToKillOnCloseJobWithNative,
  assignHostProcessToStrictKillOnCloseJobWithNative,
  assignProcessToHostKillOnCloseJobWithNative,
  canReleaseHostProcessKillOnCloseJob,
  releaseHostProcessKillOnCloseJob
} from './windows-host-job'

export { canReleaseHostProcessKillOnCloseJob, releaseHostProcessKillOnCloseJob }
import {
  getPtyActiveProcessLimit,
  setConfiguredPtyActiveProcessLimit
} from './windows-pty-process-limit'

export { getPtyActiveProcessLimit }

/** Kernel job handles own ConPTY descendants across PID reuse/reparenting (#9045/#10475/#10087). Per-PTY jobs make explicit teardown exact without kill-on-close, preserving background children on clean shell exit. */

declare const __ORCA_BUN_AOT__: boolean | undefined

type ConptyNative = {
  terminateJob: (id: number, shellPid: number) => boolean
  listJobProcessIds: (id: number, shellPid: number) => number[] | null
  assignCurrentProcessToJob: () => boolean
  assignCurrentProcessToStrictJob?: () => boolean
  /** Absent on builds that predate the terminal process ceiling. */
  setActiveProcessLimit?: (limit: number) => boolean
}

type SelfOwnedPty = IPty & {
  jobRootProcessIsWrapper?: true
  shellProcessId?: number
  terminateOwnedTree?: () => JobTerminationOutcome | Promise<JobTerminationOutcome>
  listOwnedProcessIds?: () => readonly number[] | null
  listOwnedProcessIdsAsync?: () => Promise<readonly number[] | null>
}

/** The gate's pid never proves that its user shell remains alive. */
export function ptyShellProcessId(proc: IPty): number | undefined {
  const owned: SelfOwnedPty = proc
  return owned.jobRootProcessIsWrapper ? owned.shellProcessId : proc.pid
}

let cachedNative: ConptyNative | null | undefined
let nativeLoader: () => ConptyNative | null = loadConptyNative

function loadConptyNative(): ConptyNative | null {
  if (cachedNative !== undefined) {
    return cachedNative
  }
  if (process.platform !== 'win32' || (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__)) {
    cachedNative = null
    return cachedNative
  }
  try {
    const requireFromMain = installSiblingRequire(__filename)
    const { loadNativeModule } = requireFromMain('node-pty/lib/utils') as {
      loadNativeModule: (name: string) => { module: unknown }
    }
    const native = loadNativeModule('conpty').module as Partial<ConptyNative>
    // Feature-detect patched symbols; unpatched node-pty must degrade without throwing.
    cachedNative =
      typeof native?.terminateJob === 'function' && typeof native?.listJobProcessIds === 'function'
        ? (native as ConptyNative)
        : null
  } catch {
    cachedNative = null
  }
  return cachedNative
}

/** Pair private PTY ID with shell PID defensively: winpty's separate counter can collide with a live ConPTY ID; native code rejects mismatches. */
function ptyJobTarget(proc: IPty): { id: number; shellPid: number } | null {
  const id = (proc as unknown as { _pty?: unknown })._pty
  const shellPid = proc.pid
  if (!Number.isInteger(id) || !Number.isInteger(shellPid) || (shellPid as number) <= 0) {
    return null
  }
  return { id: id as number, shellPid: shellPid as number }
}

export type JobTerminationOutcome = 'terminated' | 'unavailable'

/** Unavailable job ownership is never successful termination; callers must use their fallback. */
export function terminatePtyJob(
  proc: IPty,
  isAgent = false
): JobTerminationOutcome | Promise<JobTerminationOutcome> {
  return isAgent ? terminateAgentJob(proc) : terminateOwnedJob(proc)
}

function isSharedServer(command: string): boolean {
  const [exe = '', ...args] = parseWindowsCommandLine(command)
  const name = win32
    .basename(exe)
    .toLowerCase()
    .replace(/\.exe$/, '')
  return argvRequestsBackgroundOpen(args) || isCodexManagedDaemonCommand([name, ...args].join(' '))
}

// Git Bash and Store PowerShell can launch commands outside the terminal's job.
async function escapedAgentCommands(proc: IPty) {
  const rows = await readWindowsProcessTableFresh()
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  const born = byPid.get(proc.pid)?.creationTimeMs
  if (born === undefined) {
    return null
  }
  const root = { pid: proc.pid, born }
  const tree = windowsProcessDescendants(rows, root, true)
  // Confirm the root still belongs to this PTY after the table read, before breaking ancestry.
  const job = new Set(await listPtyJobProcessIdsAsync(proc))
  if (!tree || !job.has(root.pid)) {
    return null
  }
  // The walk visits parents first. A shared server's children belong to all its clients.
  const spared = new Set<number>()
  const members = tree.filter(({ pid }) => {
    const row = byPid.get(pid)!
    if (
      spared.has(row.ppid) ||
      (!job.has(pid) && (!row.command || row.commandLineUnavailable || isSharedServer(row.command)))
    ) {
      spared.add(pid)
      return false
    }
    return !job.has(pid)
  })
  return { root, members }
}

async function terminateAgentJob(proc: IPty): Promise<JobTerminationOutcome> {
  const escaped = await withTimeout(escapedAgentCommands(proc), 200, null)
  const outcome = await terminateOwnedJob(proc)
  if (escaped && outcome === 'terminated') {
    try {
      terminateWindowsProcessTreeMembers(escaped)
    } catch {
      // A failed cleanup cannot undo job termination or authorize a PID-based fallback.
    }
  }
  return outcome
}

function terminateOwnedJob(proc: IPty): JobTerminationOutcome | Promise<JobTerminationOutcome> {
  const owned: SelfOwnedPty = proc
  if (typeof owned.terminateOwnedTree === 'function') {
    let outcomeOrPromise: JobTerminationOutcome | Promise<JobTerminationOutcome>
    try {
      outcomeOrPromise = owned.terminateOwnedTree()
    } catch {
      return 'unavailable'
    }
    const recordIfTerminated = (outcome: JobTerminationOutcome): JobTerminationOutcome => {
      if (outcome === 'terminated') {
        recordSelfInitiatedTreeKill({
          pid: proc.pid,
          site: 'windows-pty-job-teardown',
          scope: 'win-pty-job'
        })
      }
      return outcome
    }
    if (outcomeOrPromise instanceof Promise) {
      return outcomeOrPromise.then(recordIfTerminated, () => 'unavailable' as const)
    }
    return recordIfTerminated(outcomeOrPromise)
  }
  const target = ptyJobTarget(proc)
  const native = nativeLoader()
  if (!target || !native) {
    return 'unavailable'
  }
  let terminated: boolean
  try {
    terminated = native.terminateJob(target.id, target.shellPid)
  } catch {
    return 'unavailable'
  }
  if (!terminated) {
    return 'unavailable'
  }
  // Keep diagnostics outside the native catch: a breadcrumb throw must not downgrade termination and escalate taskkill.
  recordSelfInitiatedTreeKill({
    pid: target.shellPid,
    site: 'windows-pty-job-teardown',
    scope: 'win-pty-job'
  })
  return 'terminated'
}

/** Null means unverifiable, never dead: shell exit closes the job even while its handle record survives until kill(). Tracked jobs include detached descendants; see docs/agents-md-refs/ssh-execution-boundary.md. */
export function listPtyJobProcessIds(proc: IPty): readonly number[] | null {
  const owned: SelfOwnedPty = proc
  if (typeof owned.listOwnedProcessIds === 'function') {
    try {
      return owned.listOwnedProcessIds()
    } catch {
      return null
    }
  }
  const target = ptyJobTarget(proc)
  const native = nativeLoader()
  if (!target || !native) {
    return null
  }
  try {
    return native.listJobProcessIds(target.id, target.shellPid)
  } catch {
    return null
  }
}

/** Async Windows job-membership query for out-of-process PTY hosts; falls back to sync native read. */
export async function listPtyJobProcessIdsAsync(proc: IPty): Promise<readonly number[] | null> {
  const owned: SelfOwnedPty = proc
  if (typeof owned.listOwnedProcessIdsAsync === 'function') {
    try {
      return await owned.listOwnedProcessIdsAsync()
    } catch {
      return null
    }
  }
  return listPtyJobProcessIds(proc)
}

/** Assign the terminal daemon to a separate kill-on-close job before its first PTY; existing children cannot join retroactively. Do this in the spawn path after readiness to avoid loading ConPTY during startup. Never assign app-main: sessions must survive its crashes. Per-PTY jobs stay non-kill-on-close to preserve clean-exit background children. Refused nesting returns false (#9195/#10415). */
export function assignHostProcessToKillOnCloseJob(): boolean {
  return assignHostProcessToKillOnCloseJobWithNative(nativeLoader)
}

/** Enroll an adopted detached Rust PTY host into this daemon's kill-on-close job (Windows 8+ nested jobs). */
export function assignProcessToHostKillOnCloseJob(pid: number): boolean {
  return assignProcessToHostKillOnCloseJobWithNative(pid)
}

/** Native messaging helpers must inherit ownership even when they request breakaway. */
export function assignHostProcessToStrictKillOnCloseJob(): boolean {
  return assignHostProcessToStrictKillOnCloseJobWithNative(nativeLoader)
}

/** An ActiveProcessLimit for every later ConPTY's job; false when this build cannot set one. */
export function setPtyActiveProcessLimit(limit: number): boolean {
  if (!setConfiguredPtyActiveProcessLimit(limit)) {
    return false
  }
  const native = nativeLoader()
  let nativeApplied = false
  if (typeof native?.setActiveProcessLimit === 'function') {
    try {
      nativeApplied = native.setActiveProcessLimit(limit)
    } catch {
      nativeApplied = false
    }
  }
  return (
    nativeApplied ||
    (process.platform === 'win32' && (isBunStandaloneRuntime() || hasActiveRustPtyHostClient()))
  )
}

/** Whether this build can own PTY trees with job objects at all. */
export function isPtyJobOwnershipAvailable(): boolean {
  return (process.platform === 'win32' && hasActiveRustPtyHostClient()) || nativeLoader() !== null
}

type UnreadyWindowsPty = IPty & { _agent?: { kill?: () => void } }

// Bypass node-pty's output-deferred kill to release silent ConPTY hosts, input pipes and output workers immediately.
export function killConptyNow(proc: IPty): boolean {
  const pane: UnreadyWindowsPty = proc
  try {
    if (!pane._agent?.kill) {
      return false
    }
    pane._agent.kill()
    return true
  } catch {
    return false
  }
}
