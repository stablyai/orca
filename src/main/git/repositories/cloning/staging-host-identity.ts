import { createHash } from 'node:crypto'
import { readFile, readlink } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'

const HOST_PROBE_TIMEOUT_MS = 5_000
let cachedHostTagPromise: Promise<string | null> | null = null

function hashHostIdentity(identity: string): string {
  return createHash('sha256').update(identity).digest('hex').slice(0, 8)
}

async function resolveStagingHostTag(): Promise<string | null> {
  if (process.platform === 'linux') {
    try {
      // Boot + PID-namespace scoped on Linux so cloned VMs sharing /etc/machine-id and containers never collide.
      const [bootId, pidNamespace] = await Promise.all([
        readFile('/proc/sys/kernel/random/boot_id', 'utf8'),
        readlink('/proc/self/ns/pid')
      ])
      const trimmedBoot = bootId.trim()
      const trimmedNs = pidNamespace.trim()
      return trimmedBoot && trimmedNs ? hashHostIdentity(`linux:${trimmedBoot}:${trimmedNs}`) : null
    } catch {
      return null
    }
  }
  if (process.platform === 'darwin') {
    try {
      // IOPlatformUUID is unique per Mac and persists across reboots (macOS has no PID namespaces).
      const result = await runProcess({
        program: '/usr/sbin/ioreg',
        args: ['-rd1', '-c', 'IOPlatformExpertDevice'],
        timeoutMs: HOST_PROBE_TIMEOUT_MS
      })
      const platformUuid =
        result.code === 0 ? /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(result.stdout)?.[1]?.trim() : ''
      return platformUuid ? hashHostIdentity(`darwin:${platformUuid}`) : null
    } catch {
      return null
    }
  }
  if (process.platform === 'win32') {
    try {
      const result = await runProcess({
        program: windowsSystem32Binary('reg.exe'),
        args: ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
        timeoutMs: HOST_PROBE_TIMEOUT_MS
      })
      const guid =
        result.code === 0
          ? /^\s*MachineGuid\s+REG_\w+\s+(.+?)\s*$/im.exec(result.stdout)?.[1]?.trim()
          : undefined
      return guid ? hashHostIdentity(`win32:${guid.toLowerCase()}`) : null
    } catch {
      return null
    }
  }
  return null
}

/** Unique host + PID-namespace tag for dead-PID sweeping, or null when locality cannot be proven. */
export function getStagingHostTag(): Promise<string | null> {
  cachedHostTagPromise ??= resolveStagingHostTag()
  return cachedHostTagPromise
}
