import { hasRegisteredPtyWithPid, listRegisteredPtys } from '../memory/pty-registry'
import { LSOF_NONBLOCKING_ARGS } from '#shared/process-observation/lsof-nonblocking-args'
import { unescapeLsofName } from '#shared/process-observation/lsof-name-unescape'
import { runPortScanCommand } from './port-scan-command-client'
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
    ['-ax', '-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-o', 'command='],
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

  const rowsByPid = new Map<number, AncestorProcessRow>()
  const commandLines = new Map<number, string | undefined>()
  for (const line of commandOutput.stdout.split('\n')) {
    // The scan's en_US locale gives BSD ps a fixed-width lstart, e.g. Thu Sep  3 16:02:01 2026.
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.{24})(?:\s+(.*))?$/)
    if (!match) {
      continue
    }
    const pid = Number.parseInt(match[1], 10)
    const creationTimeMs = Date.parse(match[3])
    rowsByPid.set(pid, {
      pid,
      ppid: Number.parseInt(match[2], 10),
      ...(Number.isFinite(creationTimeMs) ? { creationTimeMs } : {})
    })
    commandLines.set(pid, match[4]?.trim() || undefined)
  }

  for (const pid of pids) {
    const row = rowsByPid.get(pid)
    const existing = result.get(pid)
    if (row || existing) {
      result.set(pid, {
        ...existing,
        ...(row?.creationTimeMs !== undefined ? { creationTimeMs: row.creationTimeMs } : {}),
        commandLine: commandLines.get(pid) || undefined
      })
    }
  }

  if (hasRegisteredPtyWithPid()) {
    const terminalsByPid = terminalsByRootPid(listRegisteredPtys())
    for (const [pid, entry] of result) {
      const terminal = findOwningTerminalPty({
        startPid: pid,
        rowsByPid,
        terminalsByPid,
        requireStartTimes: true
      })
      if (terminal) {
        result.set(pid, { ...entry, terminalPtyId: terminal.ptyId })
      }
    }
  }

  return result
}
