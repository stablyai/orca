import { readdir } from 'node:fs/promises'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { SystemPtyLimit } from '../daemon/admission/system-pty-limit'

type SystemPtys = { used: number; limit: number }

const macLimit = new SystemPtyLimit()
let cachedLimit: { value: number | null; expires: number } | undefined
let sampling = false

async function linuxCounter(name: 'max' | 'nr'): Promise<number> {
  const { buffer } = await readNodeFileWithinLimit(`/proc/sys/kernel/pty/${name}`, 1024)
  const text = buffer.toString().trim()
  const count = Number(text)
  return /^\d+$/.test(text) && Number.isSafeInteger(count) ? count : Number.NaN
}

async function sampleSystemPtys(): Promise<SystemPtys | undefined> {
  if (process.platform === 'linux') {
    // Both counters are global. The terminal admission limit can be lower on a devpts mount.
    const limit = await linuxCounter('max')
    const used = await linuxCounter('nr')
    return limit > 0 && used >= 0 ? { used, limit } : undefined
  }
  if (process.platform === 'darwin') {
    // Avoid spawning sysctl every time the open popover refreshes.
    if (!cachedLimit || performance.now() >= cachedLimit.expires) {
      cachedLimit = { value: await macLimit.read(), expires: performance.now() + 60_000 }
    }
    const limit = cachedLimit.value
    if (limit !== null) {
      // XNU creates one /dev/ttysNNN slave node per allocated ptmx clone.
      const devices = await readdir('/dev')
      return { used: devices.filter((name) => /^ttys\d{3}$/.test(name)).length, limit }
    }
  }
  return undefined
}

export async function collectSystemPtys(): Promise<SystemPtys | undefined> {
  // Do not queue more filesystem work if the previous probe outlived its deadline.
  if (sampling) {
    return undefined
  }
  sampling = true
  return withTimeout(
    sampleSystemPtys().finally(() => {
      sampling = false
    }),
    250,
    undefined
  )
}
