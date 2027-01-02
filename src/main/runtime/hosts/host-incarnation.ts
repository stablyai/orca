import { readFile } from 'node:fs/promises'
import { uptime } from 'node:os'

let cached: string | null = null

/** Changes when the machine or container restarts, not when Orca does: the terminal daemon and its
 *  agents survive an Orca restart but not this. Linux: kernel boot id plus PID 1's start time (a
 *  container's own init); elsewhere the boot time to the minute. Null until the first read settles. */
export function readHostIncarnation(): string | null {
  return cached
}

async function loadHostIncarnation(): Promise<void> {
  cached = process.platform === 'linux' ? await linuxHostIncarnation() : bootTimeIncarnation()
}

async function linuxHostIncarnation(): Promise<string | null> {
  try {
    const [bootId, stat] = await Promise.all([
      readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
      readFile('/proc/1/stat', 'utf8')
    ])
    // Fields after the parenthesised command; starttime is field 22, the 20th after it.
    const initStart = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
    return bootId.trim() && initStart ? `${bootId.trim()}:${initStart}` : null
  } catch {
    return null
  }
}

function bootTimeIncarnation(): string | null {
  const bootMinute = Math.round((Date.now() - uptime() * 1000) / 60_000)
  return Number.isFinite(bootMinute) ? `boot:${bootMinute}` : null
}

void loadHostIncarnation()
