import { runProcess } from '@orca/process-host'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { awaitDaemonValueWithinCallerDeadline } from '../launch/daemon-request-deadline'

function positiveInteger(raw: string): number | null {
  const text = raw.trim()
  const value = Number(text)
  return /^\d+$/.test(text) && Number.isSafeInteger(value) && value > 0 ? value : null
}

/** Host-wide ceiling: kernel.pty.max alone. A devpts mount's max= caps one instance, not the host. */
export function parseLinuxGlobalPtyLimit(raw: string): number | null {
  return positiveInteger(raw)
}

export function parseLinuxPtyLimit(globalRaw: string, mounts: string): number | null {
  const global = positiveInteger(globalRaw)
  if (global === null) {
    return null
  }
  let offset = 0
  while (offset < mounts.length) {
    const match = mounts.indexOf('/dev/pts', offset)
    if (match === -1) {
      break
    }
    const start = mounts.lastIndexOf('\n', match) + 1
    const end = mounts.indexOf('\n', match)
    offset = end === -1 ? mounts.length : end + 1
    const fields = mounts.slice(start, offset).split(/\s+/, 4)
    if (fields[1] === '/dev/pts' && fields[2] === 'devpts') {
      const maximum = fields[3]?.split(',').find((part) => part.startsWith('max='))
      if (!maximum) {
        return global
      }
      const local = positiveInteger(maximum.slice(4))
      // The reserve belongs to mount namespaces, not UIDs; this reports capacity, never free slots.
      return local === null ? null : Math.min(global, local)
    }
  }
  return global
}

async function probeSystemPtyLimit(): Promise<number | null> {
  if (process.platform === 'darwin') {
    const result = await runProcess({
      program: '/usr/sbin/sysctl',
      args: ['-n', 'kern.tty.ptmx_max'],
      timeoutMs: 1_000,
      maxOutputBytes: 1024
    })
    return result.code === 0 && !result.timedOut && !result.outputTruncated
      ? positiveInteger(result.stdout)
      : null
  }
  if (process.platform === 'linux') {
    const [global, mounts] = await Promise.all([
      readNodeFileWithinLimit('/proc/sys/kernel/pty/max', 1024),
      readNodeFileWithinLimit('/proc/self/mounts', 1024 * 1024)
    ])
    return parseLinuxPtyLimit(global.buffer.toString('utf8'), mounts.buffer.toString('utf8'))
  }
  return null
}

/** A stuck filesystem probe stays coalesced; caller deadlines never create more outstanding I/O. */
export class SystemPtyLimit {
  private readonly pending = new InFlightPromiseDedupe<number | null>(0, 1)
  constructor(private readonly probe: () => Promise<number | null> = probeSystemPtyLimit) {}

  async read(): Promise<number | null> {
    const result = await awaitDaemonValueWithinCallerDeadline(
      this.pending.run('system', () => this.probe().catch(() => null)),
      Date.now() + 1_100
    )
    return result.completed ? result.value : null
  }
}
