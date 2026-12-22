import { readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { loadWindowsNativeRegistry } from '../windows/windows-native-registry'

let bootId: string | null | undefined
let reading: Promise<string | null> | undefined

/** A per-boot id the clock can't move: Linux boot_id, macOS boot session UUID, Windows boot count. */
export function readSystemBootId(): Promise<string | null> {
  if (bootId !== undefined) {
    return Promise.resolve(bootId)
  }
  reading ??= readBootId().then((id) => (bootId = id))
  return reading
}

/** The id for sync callers: null until the read primed at startup lands. */
export function currentSystemBootId(): string | null {
  if (bootId === undefined) {
    void readSystemBootId()
  }
  return bootId ?? null
}

/** A process cannot outlive its boot, so a record stamped in another boot names no live process. */
export async function recordedInAnotherBoot(recorded: {
  bootId?: string | null
}): Promise<boolean> {
  if (!recorded.bootId) {
    return false
  }
  const current = await readSystemBootId()
  return current !== null && current !== recorded.bootId
}

async function readBootId(): Promise<string | null> {
  if (process.platform === 'linux') {
    return (
      (await readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '')).trim() || null
    )
  }
  if (process.platform === 'win32') {
    return windowsBootCount()
  }
  if (process.platform !== 'darwin') {
    return null
  }
  const result = await runProcess({
    program: '/usr/sbin/sysctl',
    args: ['-n', 'kern.bootsessionuuid'],
    timeoutMs: 5_000,
    maxOutputBytes: 1024
  }).catch(() => null)
  return (result?.code === 0 && result.stdout.trim()) || null
}

function windowsBootCount(): string | null {
  try {
    const registry = loadWindowsNativeRegistry()
    const key = registry.getRegistryKey(registry.HK.LM, WINDOWS_BOOT_COUNT_KEY)
    const count = key?.BootId?.value
    return typeof count === 'number' && Number.isSafeInteger(count) ? `boot-count:${count}` : null
  } catch {
    return null
  }
}

// Windows counts boots here (the prefetcher's BootId), readable without elevation.
const WINDOWS_BOOT_COUNT_KEY =
  'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Memory Management\\PrefetchParameters'
