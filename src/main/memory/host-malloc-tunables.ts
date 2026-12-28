import { readFile } from 'node:fs/promises'

/**
 * glibc keeps the ~70 MB V8 frees after compiling orcad's bundle stranded in its main arena; serving
 * allocations of 16 KB and up from mmap returns them (WSL host orcad 232 -> 192 MB, daemon 79 -> 71 MB
 * at idle, flood throughput unchanged). glibc reads GLIBC_TUNABLES only at exec, so the launch sets it
 * and each host process removes it at once: shells, agents and git must keep the user's malloc.
 */

export const HOST_MALLOC_TUNABLES = 'glibc.malloc.mmap_threshold=16384'
export const GLIBC_TUNABLES_ENV = 'GLIBC_TUNABLES'
/** Says the launch, not the user, set GLIBC_TUNABLES; nothing else may be removed. */
export const HOST_MALLOC_TUNABLES_ENV = 'ORCA_HOST_MALLOC_TUNABLES'

const AT_PAGESZ = 6n

let claimed: string | null = null

/** A GLIBC_TUNABLES the user already set (e.g. via WSLENV) wins; the claim then leaves it alone. */
export function hostMallocTunablesLaunchEnv(): [
  name: string,
  value: string,
  mode?: 'keep-existing'
][] {
  return [
    [GLIBC_TUNABLES_ENV, HOST_MALLOC_TUNABLES, 'keep-existing'],
    [HOST_MALLOC_TUNABLES_ENV, HOST_MALLOC_TUNABLES]
  ]
}

export function rememberDaemonMallocTunables(value: string): void {
  claimed = value
}

/** Blocks round up to a page, so 16 or 64 KB pages (some arm64 kernels) could cost memory instead. */
async function hasSmallPages(): Promise<boolean> {
  if (process.arch === 'x64') {
    return true
  }
  try {
    const auxv = await readFile('/proc/self/auxv')
    for (let at = 0; at + 16 <= auxv.length; at += 16) {
      if (auxv.readBigUInt64LE(at) === AT_PAGESZ) {
        return auxv.readBigUInt64LE(at + 8) === 4096n
      }
    }
  } catch {
    // Unknown page size: leave malloc alone.
  }
  return false
}

/**
 * The daemon passes on what this process claimed; otherwise a Linux daemon on plain Node gets the
 * setting here. Servers launch without it: it slows typing beside heavy output by 1-2 ms.
 */
export async function hostMallocTunablesDaemonEnv(
  daemonOnPlainNode: boolean
): Promise<Record<string, string>> {
  const value =
    claimed ??
    (daemonOnPlainNode &&
    process.platform === 'linux' &&
    process.env[GLIBC_TUNABLES_ENV] === undefined &&
    (await hasSmallPages())
      ? HOST_MALLOC_TUNABLES
      : null)
  return value === null ? {} : { [GLIBC_TUNABLES_ENV]: value, [HOST_MALLOC_TUNABLES_ENV]: value }
}
