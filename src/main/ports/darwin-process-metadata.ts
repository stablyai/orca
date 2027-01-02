import { hasRegisteredPtyWithPid, listRegisteredPtys } from '../memory/pty-registry'
import { getCheapProcessTableSnapshot } from '#shared/process-observation/tables/cheap-process-table-snapshot-reader'
import { LSOF_NONBLOCKING_ARGS } from '#shared/process-observation/lsof-nonblocking-args'
import { unescapeLsofName } from '#shared/process-observation/lsof-name-unescape'
import { runPortScanCommand } from './port-scan-command-client'
import { compactPosixClasspathCommandLine } from './port-scan-command-line'
import type { ProcessMetadata } from './local-workspace-port-scan-state'
import {
  findOwningTerminalPty,
  terminalsByRootPid,
  type AncestorProcessRow
} from './listener-terminal-pty'

export async function loadDarwinProcessMetadata(
  pids: Set<number>,
  deadline?: number
): Promise<Map<number, ProcessMetadata>> {
  const result = new Map<number, ProcessMetadata>()
  const pidList = Array.from(pids).join(',')
  if (!pidList) {
    return result
  }

  // Why (#11161): sequential, not Promise.all — the probe worker dispatches one
  // command at a time, so issuing both at once would only queue the second.
  const cwdOutput = await runPortScanCommand(
    '/usr/sbin/lsof',
    ['-O', ...LSOF_NONBLOCKING_ARGS, '-a', '-p', pidList, '-d', 'cwd', '-Fn'],
    'attribution',
    undefined,
    deadline
  )
  const commandOutput = await runPortScanCommand(
    '/bin/ps',
    ['-p', pidList, '-o', 'pid=', '-o', 'lstart=', '-o', 'command='],
    'attribution',
    undefined,
    deadline
  )

  let currentPid: number | null = null
  for (const line of cwdOutput.stdout.split('\n')) {
    if (line.startsWith('p')) {
      const pid = Number.parseInt(line.slice(1), 10)
      currentPid = Number.isFinite(pid) ? pid : null
    } else if (line.startsWith('n') && currentPid != null) {
      result.set(currentPid, {
        ...result.get(currentPid),
        cwd: unescapeLsofName(line.slice(1)) || undefined
      })
    }
  }

  // Break V8 SlicedString references so one surviving small listener cannot pin a large ps buffer.
  const detachCommandSlices = commandOutput.stdout.length > 8_192
  for (const line of commandOutput.stdout.split('\n')) {
    // The scan's en_US locale gives BSD ps a fixed-width lstart, e.g. Thu Sep  3 16:02:01 2026.
    const match = line.match(/^\s*(\d+)\s+(.{24})(?:\s+(.*))?$/)
    if (!match) {
      continue
    }
    const pid = Number.parseInt(match[1], 10)
    const creationTimeMs = Date.parse(match[2])
    const rawCommand = match[3]?.trim()
    const compacted = rawCommand ? compactPosixClasspathCommandLine(rawCommand) : undefined
    const commandLine =
      compacted && detachCommandSlices && compacted === rawCommand
        ? Buffer.from(compacted, 'utf8').toString('utf8')
        : compacted
    result.set(pid, {
      ...result.get(pid),
      creationTimeMs: Number.isFinite(creationTimeMs) ? creationTimeMs : undefined,
      commandLine
    })
  }

  // A Stop check passes a deadline and never uses the terminal, so it must not wait for this read.
  if (deadline === undefined && hasRegisteredPtyWithPid()) {
    await addOwningTerminalPtys(result)
  }

  return result
}

async function addOwningTerminalPtys(metadata: Map<number, ProcessMetadata>): Promise<void> {
  const rows = await getCheapProcessTableSnapshot().catch(() => [])
  const rowsByPid = new Map<number, AncestorProcessRow & { startedAtMs?: number }>()
  for (const { pid, ppid, startTime, startedAtMs } of rows) {
    const creationTimeMs = Date.parse(startTime ?? '')
    rowsByPid.set(pid, {
      pid,
      ppid,
      startedAtMs,
      ...(Number.isFinite(creationTimeMs) ? { creationTimeMs } : {})
    })
  }
  const terminalsByPid = terminalsByRootPid(listRegisteredPtys())
  for (const [pid, entry] of metadata) {
    const terminal = findOwningTerminalPty({
      startPid: pid,
      rowsByPid,
      terminalsByPid
    })
    if (terminal) {
      // The snapshot may predate a reused PID, so it only refines a start time ps reported, never moves it earlier.
      const creationTimeMs =
        entry.creationTimeMs && Math.max(entry.creationTimeMs, rowsByPid.get(pid)?.startedAtMs ?? 0)
      metadata.set(pid, { ...entry, creationTimeMs, terminalPtyId: terminal.ptyId })
    }
  }
}
