import { spawnProcess } from '@orca/process-host'
import { forkProcess } from '@orca/process-host/fork-process'
import type { ChildProcess } from 'node:child_process'
import { dirname } from 'node:path'
import { isBunAotExecutable } from '#shared/runtime/bun-compiled-executable'
import { installSiblingRequire, nodeModeEnv } from '#shared/runtime/install-sibling-require'
import { buildOrcaInternalChildArgs } from '#shared/runtime/orcad-internal-child'
import type { WindowsPaneProcessInventory, WindowsProcessCandidate } from './process-rows'

const CONPTY_PROCESS_LIST_TIMEOUT_MS = 3_000

type ProcessListMessage = { consoleProcessList?: unknown }

type ForkConsoleListAgent = (
  modulePath: string,
  args: string[],
  options: { silent: true }
) => ChildProcess

const forkConsoleListAgent: ForkConsoleListAgent = (modulePath, args) =>
  isBunAotExecutable()
    ? spawnProcess({
        program: process.execPath,
        // The AOT runtime has no Bun CLI, so a plain fork exits 70 before the script loads (#82871).
        args: buildOrcaInternalChildArgs('run-script', [modulePath, ...args]),
        cwd: dirname(process.execPath),
        stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
        env: nodeModeEnv(process.env)
      })
    : forkProcess({ modulePath, args, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] })

type WindowsConsoleAttachedProcessDeps = {
  forkProcess?: ForkConsoleListAgent
  resolveAgentPath?: () => string
  timeoutMs?: number
}

let requireFromForeground: NodeRequire | undefined

function resolveNodePtyConsoleListAgent(): string {
  if (process.platform !== 'win32') {
    throw new Error('Windows console list agent is only available on win32')
  }
  requireFromForeground ??= installSiblingRequire(__filename)
  return requireFromForeground.resolve('node-pty/lib/conpty_console_list_agent.js')
}

/** GetConsoleProcessList needs an attached helper because one process can own only one console.
 * Use for agent filtering/adoption that excludes detached members; job polling cannot distinguish those (#10857). */
export function readWindowsConsoleAttachedProcessIds(
  memberPid: number,
  deps: WindowsConsoleAttachedProcessDeps = {}
): Promise<ReadonlySet<number> | null> {
  if (process.platform !== 'win32' && !deps.forkProcess && !deps.resolveAgentPath) {
    return Promise.resolve(null)
  }
  if (!Number.isSafeInteger(memberPid) || memberPid <= 0) {
    return Promise.resolve(null)
  }
  let child: ChildProcess
  try {
    child = (deps.forkProcess ?? forkConsoleListAgent)(
      (deps.resolveAgentPath ?? resolveNodePtyConsoleListAgent)(),
      [String(memberPid)],
      { silent: true }
    )
  } catch {
    return Promise.resolve(null)
  }

  return new Promise((resolve) => {
    let settled = false
    const finish = (value: ReadonlySet<number> | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timeout)
      child.removeListener('message', onMessage)
      // Kill errors may arrive after timeout settlement; retain teardown listeners until exit.
      resolve(value)
    }
    const onFailure = (): void => finish(null)
    const onExit = (): void => {
      child.removeListener('error', onFailure)
      finish(null)
    }
    const onMessage = (message: ProcessListMessage): void => {
      const value = message?.consoleProcessList
      const helperPid = child.pid
      if (
        !Array.isArray(value) ||
        helperPid === undefined ||
        !value.includes(memberPid) ||
        !value.includes(helperPid) ||
        value.some((pid) => !Number.isSafeInteger(pid) || pid <= 0)
      ) {
        finish(null)
        return
      }
      // Exclude the helper so a root-only console can prove shell-only ownership.
      const consoleProcessIds = new Set(value)
      consoleProcessIds.delete(helperPid)
      finish(consoleProcessIds)
    }
    const timeout = setTimeout(() => {
      child.kill()
      finish(null)
    }, deps.timeoutMs ?? CONPTY_PROCESS_LIST_TIMEOUT_MS)
    child.once('message', onMessage)
    child.once('error', onFailure)
    child.once('exit', onExit)
  })
}

export type ReadConsoleProcessIds = (memberPid: number) => Promise<ReadonlySet<number> | null>

// Bounds staleness for the rare process that leaves its console (FreeConsole) after the read.
const PANE_CONSOLE_READ_REUSE_MS = 60_000

type PaneConsoleRead = {
  readAtMs: number
  /** Creation time of the process the read attached through: a recycled pid is another pane's process. */
  memberCreationTimeMs: number
  /** Creation time by pid of every candidate this read classified. */
  classified: Map<number, number>
  consoleProcessIds: Promise<ReadonlySet<number> | null>
}

/** Keyed by the pid each read attached through. */
const paneConsoleReads = new Map<number, PaneConsoleRead>()

/** Each read forks a helper, and CreateProcess can block the event loop for ~0.5 s under endpoint security,
 * so foreground confirmations re-run on every keystroke reuse a read until an unclassified candidate appears. */
function readReusablePaneConsole(
  memberPid: number,
  memberCreationTimeMs: number | undefined,
  candidates: readonly WindowsProcessCandidate[],
  isAgentCandidate: (candidate: WindowsProcessCandidate) => boolean,
  readConsoleProcessIds: ReadConsoleProcessIds
): Promise<ReadonlySet<number> | null> {
  if (memberCreationTimeMs === undefined) {
    // Without the member's identity a later pane holding the same pid could not be told apart.
    return readConsoleProcessIds(memberPid)
  }
  const nowMs = performance.now()
  const previous = paneConsoleReads.get(memberPid)
  if (
    previous &&
    previous.memberCreationTimeMs === memberCreationTimeMs &&
    nowMs - previous.readAtMs < PANE_CONSOLE_READ_REUSE_MS &&
    candidates.every(
      (candidate) =>
        candidate.creationTimeMs !== undefined &&
        previous.classified.get(candidate.pid) === candidate.creationTimeMs
    )
  ) {
    return previous.consoleProcessIds
  }
  for (const [pid, read] of paneConsoleReads) {
    if (nowMs - read.readAtMs >= PANE_CONSOLE_READ_REUSE_MS) {
      paneConsoleReads.delete(pid)
    }
  }
  const classified = new Map<number, number>()
  for (const candidate of candidates) {
    if (candidate.creationTimeMs !== undefined) {
      classified.set(candidate.pid, candidate.creationTimeMs)
    }
  }
  const read: PaneConsoleRead = {
    readAtMs: nowMs,
    memberCreationTimeMs,
    classified,
    consoleProcessIds: readConsoleProcessIds(memberPid)
  }
  paneConsoleReads.set(memberPid, read)
  const forget = (): void => {
    if (paneConsoleReads.get(memberPid) === read) {
      paneConsoleReads.delete(memberPid)
    }
  }
  void read.consoleProcessIds.then((consoleProcessIds) => {
    if (!consoleProcessIds) {
      forget()
      return
    }
    for (const candidate of candidates) {
      // An agent can be listed before it connects to the console, so a read that misses one is not reused.
      if (!consoleProcessIds.has(candidate.pid) && isAgentCandidate(candidate)) {
        classified.delete(candidate.pid)
      }
    }
  }, forget)
  return read.consoleProcessIds
}

/** An exited root can no longer be attached through; its direct orphans inherited the pane console from it,
 * so one that is missing from the read opened its own and the console read is not proven to be the pane's. */
export async function readPaneConsoleProcessIds(
  rootPid: number,
  inventory: WindowsPaneProcessInventory,
  isAgentCandidate: (candidate: WindowsProcessCandidate) => boolean,
  readConsoleProcessIds: ReadConsoleProcessIds
): Promise<ReadonlySet<number> | null> {
  if (!inventory.rootExited) {
    return readReusablePaneConsole(
      rootPid,
      inventory.rootCreationTimeMs,
      inventory.candidates,
      isAgentCandidate,
      readConsoleProcessIds
    )
  }
  const directOrphans = inventory.candidates.filter((candidate) => candidate.depth === 1)
  if (directOrphans.length === 0) {
    return null
  }
  const consoleProcessIds = await readReusablePaneConsole(
    directOrphans[0].pid,
    directOrphans[0].creationTimeMs,
    inventory.candidates,
    isAgentCandidate,
    readConsoleProcessIds
  )
  return consoleProcessIds && directOrphans.every((orphan) => consoleProcessIds.has(orphan.pid))
    ? consoleProcessIds
    : null
}
