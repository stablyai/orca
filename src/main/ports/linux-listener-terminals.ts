import { readFile } from 'node:fs/promises'
import { uptime } from 'node:os'
import { getProcessOutputFields } from '#shared/process-observation/process-output-field-scanner'
import { listRegisteredPtys } from '../memory/pty-registry'
import {
  findOwningTerminalPty,
  terminalsByRootPid,
  type AncestorProcessRow
} from './listener-terminal-pty'
import type { ProcessMetadata } from './local-workspace-port-scan-state'

// /proc/<pid>/stat counts in USER_HZ, 100 a second on every Linux architecture Node ships for.
const MS_PER_TICK = 10

type ListenerTerminal = Pick<ProcessMetadata, 'creationTimeMs' | 'terminalPtyId'>

/** Finds the terminal each listener runs in. Reads only the listeners and their parents. */
export async function findLinuxListenerTerminals(
  listenerPids: readonly number[]
): Promise<Map<number, ListenerTerminal>> {
  // btime in /proc/stat drops up to a second, which can keep a URL after a quick restart.
  // Uptime is cut to a tick, so subtract one: a process must never look younger than it is.
  const bootTimeMs = Date.now() - uptime() * 1000 - MS_PER_TICK
  const rowsByPid = new Map<number, AncestorProcessRow>()
  const requested = new Set(listenerPids)
  let pids = listenerPids
  while (pids.length > 0) {
    const rows = await Promise.all(pids.map(readStat))
    const parents: number[] = []
    for (const row of rows) {
      if (!row) {
        continue
      }
      const creationTimeMs = bootTimeMs + row.startTicks * MS_PER_TICK
      rowsByPid.set(row.pid, { pid: row.pid, ppid: row.ppid, creationTimeMs })
      if (row.ppid > 0 && !requested.has(row.ppid)) {
        requested.add(row.ppid)
        parents.push(row.ppid)
      }
    }
    pids = parents
  }
  const found = new Map<number, ListenerTerminal>()
  const terminalsByPid = terminalsByRootPid(listRegisteredPtys())
  for (const pid of listenerPids) {
    const terminal = findOwningTerminalPty({ startPid: pid, rowsByPid, terminalsByPid })
    if (terminal) {
      found.set(pid, {
        creationTimeMs: rowsByPid.get(pid)?.creationTimeMs,
        terminalPtyId: terminal.ptyId
      })
    }
  }
  return found
}

async function readStat(
  pid: number
): Promise<{ pid: number; ppid: number; startTicks: number } | undefined> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf-8').catch(() => '')
  // The command name may hold spaces and brackets, so count fields after its last bracket.
  const fields = getProcessOutputFields(stat.slice(stat.lastIndexOf(')') + 1), 20)
  return fields.length < 20
    ? undefined
    : { pid, ppid: Number(fields[1]), startTicks: Number(fields[19]) }
}
