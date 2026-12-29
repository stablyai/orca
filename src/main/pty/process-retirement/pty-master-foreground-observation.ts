import type { StepScriptTarget } from '#shared/agent-launch/catalog/agent-executable-identity'
import type { PtyForegroundGroupReader } from '../../../shared/terminal/pty/ingress/pty-startup-ingress-contract'
import {
  getCommandTokenPathBasename,
  getFirstCommandToken
} from '../../../shared/shell/command-resolution/command-token-scanner'
import { recognizeAgentProcessFromCommandLine } from '../../../shared/agent-status/process/agent-process-recognition'
import { selectForegroundProcessCandidate } from '../../../shared/agent-status/process/foreground-process-selection'
import { resolveOuterWrapperForegroundProcess } from '../../../shared/agent-status/process/foreground-wrapper-agent'
import { resolveVerifiedTtyGroupForegroundAgentProof } from '../../providers/foreground/foreground-agent-identity'
import { withProcessDepths } from '../../providers/foreground/foreground-agent-identity-selection'
import {
  unreadableArgvName,
  type ProcessTableRow
} from '../../../shared/process-observation/tables/process-table-snapshot'
import { isShellProcess } from '../../../shared/agent-status/process/shell-process-detection'
import type { TerminalForegroundSample } from '../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import { listChildProcessIds } from '../../../shared/terminal/pty/native-process/shell-process-readiness'
import { isRetiredPtyMaster } from './node-pty-master-fd-retirement'
import { readPtsName } from './node-pty-pts-name'
import {
  normalizePtyTty,
  readTerminalTty,
  readPtyTerminalRows,
  readTerminalPs
} from './terminal-process-rows'

// Kiro's shell integration execs this pty relay over the pane's shell, titled after that shell.
const KIRO_RELAY_TITLE = /^\S+ \(kiro-cli-term\)(?:\s|$)/

/** Undefined means an older native image; null means a supported query failed. */
export function readPtyForegroundGroup(proc: unknown): number | null | undefined {
  if (isRetiredPtyMaster(proc)) {
    return null
  }
  if (
    !proc ||
    typeof proc !== 'object' ||
    !('getForegroundProcessGroup' in proc) ||
    typeof proc.getForegroundProcessGroup !== 'function'
  ) {
    return undefined
  }
  try {
    const group: unknown = proc.getForegroundProcessGroup()
    return group === undefined
      ? undefined
      : typeof group === 'number' && Number.isSafeInteger(group) && group > 0
        ? group
        : null
  } catch {
    return null
  }
}

/** ConPTY has no foreground process group, so Windows PTYs get no reader. */
export function ptyForegroundGroupReader(proc: unknown): PtyForegroundGroupReader | undefined {
  return process.platform === 'win32' ? undefined : () => readPtyForegroundGroup(proc)
}

export function resolvePtyForegroundMembers(
  rows: readonly ProcessTableRow[],
  group: number
): TerminalForegroundSample {
  const front = rows.filter((row) => row.pgid === group && !/[TZ]/.test(row.stat))
  if (
    !front.length ||
    front.some((row) => {
      const name = unreadableArgvName(row.command)
      return !row.command.trim() || (name !== null && isShellProcess(name.replace(/^-/, '')))
    })
  ) {
    return { verdict: 'unverifiable', reason: 'foreground_argv_unreadable' }
  }
  const candidates = withProcessDepths(rows)
  const foreground = candidates.filter((row) => row.pgid === group && !/[TZ]/.test(row.stat))
  const selected = selectForegroundProcessCandidate(foreground, candidates)
  const name = (row: ProcessTableRow): string =>
    getCommandTokenPathBasename(getFirstCommandToken(row.command)).replace(/^-/, '')
  // An interpreter running an agent script (`bash ~/.local/bin/claude`) is that agent, not a returned shell.
  const nonShell = foreground.filter(
    (row) =>
      !isShellProcess(name(row)) || recognizeAgentProcessFromCommandLine(row.command) !== null
  )
  const ordinary = [...(nonShell.length ? nonShell : foreground)].sort(
    (a, b) => b.depth - a.depth
  )[0]
  return {
    verdict: 'observed',
    source: 'pty-master',
    foregroundKind: nonShell.length ? 'non-shell' : 'shell',
    processName: front.some((row) => unreadableArgvName(row.command) !== null)
      ? null
      : selected
        ? resolveOuterWrapperForegroundProcess(selected.recognized, selected.candidate, candidates)
        : foreground.some((row) => recognizeAgentProcessFromCommandLine(row.command))
          ? null
          : name(ordinary) || null
  }
}

export async function readPtyForegroundGroupLive(
  proc: unknown
): Promise<number | null | undefined> {
  if (isRetiredPtyMaster(proc)) {
    return null
  }
  if (
    proc &&
    typeof proc === 'object' &&
    'getForegroundProcessGroupAsync' in proc &&
    typeof proc.getForegroundProcessGroupAsync === 'function'
  ) {
    try {
      const group: unknown = await proc.getForegroundProcessGroupAsync()
      return typeof group === 'number' && Number.isSafeInteger(group) && group > 0 ? group : null
    } catch {
      return null
    }
  }
  return readPtyForegroundGroup(proc)
}

/** Bound both coherence attempts to one decision deadline; never poll until a program appears. */
export async function observePtyForeground(
  proc: { pid: number },
  owns: () => boolean,
  deadlineMs = Date.now() + 3_000,
  stepScriptTarget?: StepScriptTarget
): Promise<TerminalForegroundSample> {
  const unknown = (reason: string): TerminalForegroundSample => ({
    verdict: 'unverifiable',
    reason
  })
  const alive = (): boolean => owns() && !isRetiredPtyMaster(proc)
  if (process.platform === 'win32') {
    return unknown('windows_foreground_unavailable')
  }
  for (let attempt = 0; attempt < 2 && Date.now() < deadlineMs; attempt++) {
    if (!alive()) {
      return unknown('session_changed')
    }
    const group = await readPtyForegroundGroupLive(proc)
    if (group === null) {
      return unknown('master_unavailable')
    }
    const physicalTty = readPtsName(proc)
    const tty =
      group === undefined
        ? await readTerminalTty(proc.pid, Math.max(1, deadlineMs - Date.now()))
        : physicalTty
    if (
      !alive() ||
      !tty ||
      (physicalTty && normalizePtyTty(physicalTty) !== normalizePtyTty(tty))
    ) {
      return unknown('terminal_unavailable')
    }
    const readRows = () => readPtyTerminalRows(tty, proc.pid, deadlineMs - Date.now())
    const rows = await readRows()
    if (!alive()) {
      return unknown('session_changed')
    }
    if (!rows) {
      return unknown('process_table_unreadable')
    }
    const root = rows.find((row) => row.pid === proc.pid)
    const before = group ?? root?.tpgid
    const readGroupAfter = async (): Promise<number | null | undefined> => {
      if (group !== undefined) {
        return await readPtyForegroundGroupLive(proc)
      }
      const fallbackAfter = await readTerminalPs(
        ['-p', String(proc.pid), '-o', 'tpgid=,tty='],
        Math.max(1, deadlineMs - Date.now())
      )
      const match = fallbackAfter?.trim().match(/^(\d+)\s+(\S+)$/)
      return match && normalizePtyTty(match[2]) === normalizePtyTty(tty) ? Number(match[1]) : null
    }
    const after = await readGroupAfter()
    if (!alive() || Date.now() > deadlineMs) {
      return unknown('session_changed')
    }
    if (!before || before <= 0 || !after) {
      return unknown('foreground_group_unavailable')
    }
    if (before !== after) {
      continue
    }
    if (rows.some((row) => row.tpgid !== before)) {
      continue
    }
    const front = rows.filter((row) => row.pgid === before)
    if (front.length === 1 && KIRO_RELAY_TITLE.test(front[0].command.trim())) {
      return observeKiroRelayedForeground(front[0].pid, tty, owns, deadlineMs)
    }
    const sample = resolvePtyForegroundMembers(rows, before)
    const verified =
      sample.verdict === 'observed'
        ? await resolveVerifiedTtyGroupForegroundAgentProof(rows, before, {
            deadlineMs,
            readFreshSnapshot: readRows,
            stepScriptTarget
          })
        : null
    if (!alive() || Date.now() > deadlineMs) {
      return unknown('session_changed')
    }
    if (sample.verdict === 'observed') {
      const confirmedGroup = await readGroupAfter()
      if (!alive() || Date.now() > deadlineMs) {
        return unknown('session_changed')
      }
      if (!confirmedGroup) {
        return unknown('foreground_group_unavailable')
      }
      if (confirmedGroup !== before) {
        continue
      }
    }
    const source = group === undefined ? 'posix-process-table' : 'pty-master'
    if (sample.verdict === 'unverifiable') {
      return { ...sample, source }
    }
    return {
      ...sample,
      source,
      tty: normalizePtyTty(tty) ?? tty,
      foregroundPgid: before,
      ...(verified !== null
        ? {
            verifiedForegroundAgent: verified.verifiedForegroundAgent,
            verifiedForegroundProcessKey: verified.verifiedForegroundProcessKey
          }
        : {})
    }
  }
  return unknown('foreground_group_changed')
}

/** The relay's own title proves nothing: read the inner terminal, and admit a program there only when it is an agent. */
async function observeKiroRelayedForeground(
  relayPid: number,
  paneTty: string,
  owns: () => boolean,
  deadlineMs: number
): Promise<TerminalForegroundSample> {
  for (const pid of await listChildProcessIds(relayPid).catch(() => [])) {
    const tty = await readTerminalTty(pid, Math.max(1, deadlineMs - Date.now()))
    if (!tty || tty === normalizePtyTty(paneTty)) {
      continue
    }
    const sample = await observePtyForeground({ pid }, owns, deadlineMs)
    if (sample.verdict !== 'observed' || sample.foregroundKind === 'shell') {
      return sample
    }
    // Command lines, not names: Kiro's startup hooks run `kiro-cli` in this terminal too.
    // Still in front: an agent suspended since the sample left the terminal to its shell.
    const rows = await readPtyTerminalRows(tty, pid, deadlineMs - Date.now())
    return sample.tty === tty &&
      rows?.some(
        (row) =>
          row.pgid === sample.foregroundPgid &&
          row.tpgid === row.pgid &&
          !/[TZ]/.test(row.stat) &&
          recognizeAgentProcessFromCommandLine(row.command)
      )
      ? sample
      : { verdict: 'unverifiable', reason: 'relayed_program_unrecognized' }
  }
  return { verdict: 'unverifiable', reason: 'relayed_terminal_unavailable' }
}
