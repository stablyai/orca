import { readdir, readFile, readlink, realpath } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { normalizeRuntimePathForLocalPlatform } from '../../../shared/file-access/cross-platform-path'
import { LSOF_NONBLOCKING_ARGS } from '../../../shared/process-observation/lsof-nonblocking-args'
import { psLocaleEnvironment } from '../../../shared/process-observation/tables/ps-locale-environment'
import {
  WorkspaceProcessesRefusedError,
  type StopWorkspaceProcesses,
  type WorkspaceProcess
} from '../../../shared/worktree/removal/workspace-processes-refusal'
import { isProcessAlive } from '../../daemon/endpoint/identity/daemon-process-inspection'
import { getKnownLocalDaemonPid } from '../../memory/local-daemon-pid'
import { listRegisteredPtys } from '../../memory/pty-registry'
import { withWorktreeRemoveStageSpan } from '../../observability/instrumentation'
import type { ProcessTableCapture } from '../../pty/process-retirement/pty-descendant-fresh-table'
import {
  collectDescendantRows,
  DESCENDANT_KILL_GRACE_MS,
  hasUnambiguousStartTime,
  readProcessTable
} from '../../pty/process-retirement/pty-descendant-termination'
import type { ProcessTableRow } from '../../pty/process-retirement/pty-process-table-parser'

export type WorkspaceProcessesPolicy = {
  /** Opt-in per caller: only callers that can show the refusal ask for it; others delete as before. */
  checkWorkspaceProcesses?: boolean
  stopWorkspaceProcesses?: StopWorkspaceProcesses
}

type CwdRecord = {
  pid: number
  cwd: string
  command?: string
  /** Its cwd did not decode losslessly, so another directory can read the same: it can refuse, never prove residency. */
  lossy?: true
}

const LSOF_TIMEOUT_MS = 4_000
const LSOF_MAX_OUTPUT_BYTES = 32 * 1024 * 1024
const STOP_POLL_MS = 100
const KILL_SETTLE_MS = 1_000

const LSOF_ESCAPE = /\\(x[0-9a-f]{2}|[\\bfnrt])/g
const LSOF_ESCAPED_BYTES = new Map([
  ['\\', 0x5c],
  ['b', 0x08],
  ['f', 0x0c],
  ['n', 0x0a],
  ['r', 0x0d],
  ['t', 0x09]
])

const LSOF_BACKSLASH_ESCAPED_CONTROLS = new Set(LSOF_ESCAPED_BYTES.values())

/** lsof writes a backslash as `\\`, a few control characters as `\n`-style escapes, and other unprintable bytes as `\xNN`.
 * `^X` stays as written: lsof prints a literal caret unescaped, so the root is compared in that form instead. */
function decodeLsofField(field: string): string {
  const bytes: Buffer[] = []
  let written = 0
  for (const match of field.matchAll(LSOF_ESCAPE)) {
    const code = match[1]
    bytes.push(
      Buffer.from(field.slice(written, match.index), 'utf8'),
      Buffer.from([
        code.length === 3 ? Number.parseInt(code.slice(1), 16) : (LSOF_ESCAPED_BYTES.get(code) ?? 0)
      ])
    )
    written = match.index + match[0].length
  }
  bytes.push(Buffer.from(field.slice(written), 'utf8'))
  return Buffer.concat(bytes).toString('utf8')
}

/** Parses `lsof -d cwd -F pcn`: a `p` line opens each process, `c` names it, `n` is its cwd. */
function parseLsofCwdRecords(stdout: string): CwdRecord[] {
  const records: CwdRecord[] = []
  let pid: number | null = null
  let command = ''
  for (const line of stdout.split('\n')) {
    const field = line.slice(1)
    if (line.startsWith('p')) {
      const parsed = Number(field)
      pid = Number.isInteger(parsed) && parsed > 0 ? parsed : null
      command = ''
    } else if (line.startsWith('c')) {
      command = decodeLsofField(field)
    } else if (line.startsWith('n') && pid !== null && field.startsWith('/')) {
      records.push({ pid, command, cwd: decodeLsofField(field) })
    }
  }
  return records
}

async function readDarwinCwdRecords(): Promise<CwdRecord[] | null> {
  const result = await runProcess({
    program: 'lsof',
    args: [...LSOF_NONBLOCKING_ARGS, '-d', 'cwd', '-F', 'pcn'],
    timeoutMs: LSOF_TIMEOUT_MS,
    maxOutputBytes: LSOF_MAX_OUTPUT_BYTES,
    env: psLocaleEnvironment()
  })
  // lsof exits 1 when it could not read some processes; the readable rest is still valid. A cut-off
  // last record could name a sibling's cwd only up to the checkout's name, so truncated output is unchecked.
  if (result.timedOut || result.outputTruncated || result.stdout.length === 0) {
    console.warn(`[worktree-removal] lsof could not list working directories (exit ${result.code})`)
    return null
  }
  return parseLsofCwdRecords(result.stdout)
}

/** Bytes that are not UTF-8 decode to U+FFFD, the same as a different directory's bytes can. */
export function decodeProcCwd(raw: Buffer): { cwd: string; lossy?: true } {
  const cwd = raw.toString('utf8')
  return Buffer.from(cwd).equals(raw) ? { cwd } : { cwd, lossy: true }
}

async function readLinuxCwdRecords(): Promise<CwdRecord[]> {
  const entries = await readdir('/proc')
  const records = await Promise.all(
    entries
      .filter((entry) => /^\d+$/.test(entry))
      // Exited, or owned by another user: neither can be listed or stopped from here.
      .map((entry) =>
        readlink(`/proc/${entry}/cwd`, { encoding: 'buffer' }).then(
          (raw): CwdRecord => ({ pid: Number(entry), ...decodeProcCwd(raw) }),
          () => null
        )
      )
  )
  return records.filter((record): record is CwdRecord => record !== null)
}

/** `null` means not checked: a Windows host (including its WSL paths) has no per-process cwd to read, and a failed scan must not block deletes. An Orca runtime inside WSL is Linux and reads `/proc`. */
async function readCwdRecords(): Promise<CwdRecord[] | null> {
  try {
    if (process.platform === 'darwin') {
      return await readDarwinCwdRecords()
    }
    if (process.platform === 'linux') {
      return await readLinuxCwdRecords()
    }
  } catch (error) {
    console.warn('[worktree-removal] could not list working directories', error)
  }
  return null
}

async function readCommand(record: CwdRecord): Promise<string> {
  if (record.command !== undefined) {
    return record.command
  }
  return (await readFile(`/proc/${record.pid}/comm`, 'utf-8').catch(() => '')).trim()
}

/** Orca's own process trees: this process, the terminal daemon, and every registered PTY. */
function collectOrcaPids(rows: ProcessTableRow[]): Set<number> {
  const roots = [
    process.pid,
    getKnownLocalDaemonPid(),
    ...listRegisteredPtys().map(({ pid }) => pid)
  ].filter((pid): pid is number => pid !== null)
  const pids = new Set(roots)
  for (const root of roots) {
    for (const { pid } of collectDescendantRows(root, rows).descendants) {
      pids.add(pid)
    }
  }
  return pids
}

/** macOS folds Unicode as its filesystem does; on Linux, names that differ only in normalization are different folders. */
/** A macOS cwd comes from lsof, where `^X` is a control character or a literal caret and letter: the root takes the same
 * form, so either reading matches and an ambiguous path refuses the delete instead of being missed. */
function asLsofPrintsPath(path: string): string {
  if (process.platform !== 'darwin') {
    return path
  }
  return Array.from(path, (char) => {
    const code = char.charCodeAt(0)
    return code < 0x20 && !LSOF_BACKSLASH_ESCAPED_CONTROLS.has(code)
      ? `^${String.fromCharCode(code + 0x40)}`
      : char
  }).join('')
}

/** A root whose lsof form holds `^X` matches either reading of it, so a match there does not prove the process is inside. */
function matchesOnlyItself(root: string): boolean {
  return process.platform !== 'darwin' || !/\^[@-_]/.test(asLsofPrintsPath(root))
}

function isInsideOrEqualOnThisHost(root: string, candidate: string): boolean {
  const rootKey = normalizeRuntimePathForLocalPlatform(asLsofPrintsPath(root), process.platform)
  const candidateKey = normalizeRuntimePathForLocalPlatform(candidate, process.platform)
  return candidateKey === rootKey || candidateKey.startsWith(`${rootKey}/`)
}

/** `null` when the table cannot be read. */
function readProcessCapture(purpose: string): Promise<ProcessTableCapture | null> {
  return readProcessTable().catch((error: unknown) => {
    console.warn(`[worktree-removal] could not read the process table ${purpose}`, error)
    return null
  })
}

async function listResidentProcesses(
  checkoutPaths: readonly string[]
): Promise<WorkspaceProcess[]> {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return []
  }
  // A cwd record names a PID, not a process: only a process alive across the whole scan owns its record.
  const before = await readProcessCapture('before listing working directories')
  const records = before && (await readCwdRecords())
  if (!records) {
    return []
  }
  const roots = (
    await Promise.all(
      checkoutPaths.map(async (root) => [root, await realpath(root).catch(() => root)])
    )
  ).flat()
  const candidates = records.filter(({ cwd }) =>
    roots.some((root) => isInsideOrEqualOnThisHost(root, cwd))
  )
  if (candidates.length === 0) {
    return []
  }
  const after = await readProcessCapture('after listing working directories')
  if (after === null) {
    return []
  }
  const startedBefore = new Map(before.rows.map((row) => [row.pid, row.startedAt]))
  const orcaPids = collectOrcaPids(after.rows)
  const rowsByPid = new Map(after.rows.map((row) => [row.pid, row]))
  const residents = new Map<number, WorkspaceProcess>()
  for (const candidate of candidates) {
    const row = rowsByPid.get(candidate.pid)
    if (row && !row.zombie && !orcaPids.has(row.pid) && !residents.has(row.pid)) {
      // Started or took its PID during the scan, within the first read's second, or matched only through
      // an ambiguous path: it refuses the delete, and only a refusal that proves it can be consented to.
      const proven =
        !candidate.lossy &&
        roots.some(
          (root) => matchesOnlyItself(root) && isInsideOrEqualOnThisHost(root, candidate.cwd)
        ) &&
        startedBefore.get(row.pid) === row.startedAt &&
        hasUnambiguousStartTime(row.startedAt, before.capturedAtMs)
      residents.set(row.pid, {
        pid: row.pid,
        startedAt: row.startedAt,
        command: await readCommand(candidate),
        ...(proven ? {} : { identityUnproven: true as const })
      })
    }
  }
  return [...residents.values()]
}

async function signalMatching(
  targets: readonly WorkspaceProcess[],
  signal: NodeJS.Signals
): Promise<number[]> {
  // Without a fresh table no PID can be verified, so nothing is signalled; the re-check decides.
  const capture = await readProcessCapture('to stop processes')
  const startedAtByPid = new Map(capture?.rows.map((row) => [row.pid, row.startedAt]))
  const signalled: number[] = []
  for (const target of targets) {
    // A recycled PID has another start time and is never signalled.
    if (
      !capture ||
      startedAtByPid.get(target.pid) !== target.startedAt ||
      !hasUnambiguousStartTime(target.startedAt, capture.capturedAtMs)
    ) {
      continue
    }
    try {
      process.kill(target.pid, signal)
      signalled.push(target.pid)
    } catch {
      // Already gone, or not ours to signal; the re-check after stopping reports what remains.
    }
  }
  return signalled
}

async function waitForExit(pids: readonly number[], timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (pids.some(isProcessAlive) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS))
  }
}

/** SIGTERM, then SIGKILL after the grace period: interactive shells ignore SIGTERM. */
async function stopResidentProcesses(
  residents: readonly WorkspaceProcess[],
  consent: StopWorkspaceProcesses
): Promise<void> {
  const targets = residents.filter(
    (resident) =>
      !resident.identityUnproven &&
      (consent === 'all' ||
        consent.some(
          ({ pid, startedAt }) => pid === resident.pid && startedAt === resident.startedAt
        ))
  )
  if (targets.length === 0) {
    return
  }
  await waitForExit(await signalMatching(targets, 'SIGTERM'), DESCENDANT_KILL_GRACE_MS)
  await waitForExit(await signalMatching(targets, 'SIGKILL'), KILL_SETTLE_MS)
}

/** Must run before Orca stops the workspace's own terminals, so a refusal leaves them and its chats in place.
 * Several paths share one scan: a removal that also deletes companion checkouts names all their processes at once. */
export function assertNoWorktreeResidentProcesses(
  checkoutPaths: string | readonly string[],
  policy: WorkspaceProcessesPolicy,
  flow: 'local' | 'remote'
): Promise<void> {
  const paths = typeof checkoutPaths === 'string' ? [checkoutPaths] : checkoutPaths
  const optedIn =
    policy.checkWorkspaceProcesses === true || policy.stopWorkspaceProcesses !== undefined
  if (!optedIn || paths.length === 0) {
    return Promise.resolve()
  }
  return withWorktreeRemoveStageSpan('resident_processes', flow, async () => {
    let residents = await listResidentProcesses(paths)
    if (residents.length > 0 && policy.stopWorkspaceProcesses !== undefined) {
      await stopResidentProcesses(residents, policy.stopWorkspaceProcesses)
      residents = await listResidentProcesses(paths)
    }
    if (residents.length > 0) {
      throw new WorkspaceProcessesRefusedError(residents)
    }
  })
}
