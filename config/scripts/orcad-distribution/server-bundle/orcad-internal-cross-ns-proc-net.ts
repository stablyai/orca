import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

const LOOPBACK_IPV4_RE = /^127\.\d+\.\d+\.\d+$/u
const LOOPBACK_IPV4_MAPPED_IPV6_RE = /^::ffff:(?:0:0|7f[0-9a-f]{2}:[0-9a-f]{1,4})$/iu
const PROC_NET_HEADER_RE = /\blocal_address\b.*\bst\b/u
const PROC_NET_LOCAL_RE = /^[0-9a-f]+:[0-9a-f]{4}$/iu
const PROC_NET_STATE_RE = /^[0-9a-f]{2}$/iu
const PROC_NET_TCP_LISTEN = '0A'
const TOP_LEVEL_NSPID_RE = /^NSpid:[ \t]+[0-9]+[ \t]*$/mu
const WSL_INTEROP_PATH = '/proc/sys/fs/binfmt_misc/WSLInterop'
const PROC_SELF_STATUS_PATH = '/proc/self/status'

function readErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined
  }
  return undefined
}

/** True only for literal loopback or unspecified local-bind IP hosts (never remote/NFS peer IPs). */
export function isLocalLoopbackHost(host: string): boolean {
  const lower = host.toLowerCase()
  return (
    LOOPBACK_IPV4_RE.test(lower) ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower === '::' ||
    LOOPBACK_IPV4_MAPPED_IPV6_RE.test(lower)
  )
}

function procNetTableHasNoListener(raw: string, port: number): boolean {
  const lines = raw.split(/\r?\n/u).filter((line) => line.trim() !== '')
  const header = lines[0]
  if (!header || !PROC_NET_HEADER_RE.test(header)) {
    return false
  }
  for (let index = 1; index < lines.length; index += 1) {
    const cols = lines[index]!.trim().split(/\s+/u)
    if (cols.length < 4 || !PROC_NET_LOCAL_RE.test(cols[1]!) || !PROC_NET_STATE_RE.test(cols[3]!)) {
      return false
    }
    if (
      cols[3]!.toUpperCase() === PROC_NET_TCP_LISTEN &&
      Number.parseInt(cols[1]!.slice(-4), 16) === port
    ) {
      return false
    }
  }
  return true
}

/**
 * Proves no Linux TCP socket in this network namespace is listening on `port`.
 * Fails closed (`false`) if `/proc/net/tcp` is missing/unreadable/malformed, if `/proc/net/tcp6`
 * fails with any error other than `ENOENT`, or if any `TCP_LISTEN` (`0A`) entry matches `port`.
 */
export function procNetHasNoLocalTcpListener(
  port: number,
  procNetDir = '/proc/net',
  readFile: (path: string, encoding: 'utf8') => string = readFileSync
): boolean {
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    return false
  }
  for (const [index, table] of (['tcp', 'tcp6'] as const).entries()) {
    let raw: string
    try {
      raw = readFile(join(procNetDir, table), 'utf8')
    } catch (error) {
      // IPv6 may be disabled in the kernel; /proc/net/tcp itself must be readable.
      if (index === 1 && readErrorCode(error) === 'ENOENT') {
        continue
      }
      return false
    }
    if (!procNetTableHasNoListener(raw, port)) {
      return false
    }
  }
  return true
}

export type WslRootScopeHooks = {
  env?: NodeJS.ProcessEnv
  wslInteropPath?: string
  procSelfStatusPath?: string
  rootPath?: string
  exists?: (path: string) => boolean
  readFile?: (path: string, encoding: 'utf8') => string
  statDev?: (path: string) => number
}

/**
 * Proves this probe runs in a top-level WSL guest namespace and that the data root (plus the
 * metadata/readiness file that supplied the endpoint) sits on the distro's own `/` root disk,
 * not on NFS, `/mnt/c`, or a shared `wsl --mount` disk. Mirrors `orcad_pns_ended`'s locality rule.
 */
export function isWslTopLevelRootScoped(
  dataDir: string,
  sourcePath: string | undefined,
  hooks: WslRootScopeHooks = {}
): boolean {
  const env = hooks.env ?? process.env
  const exists = hooks.exists ?? existsSync
  const readFile = hooks.readFile ?? readFileSync
  const statDev = hooks.statDev ?? ((path: string) => statSync(path).dev)
  const isWsl =
    exists(hooks.wslInteropPath ?? WSL_INTEROP_PATH) ||
    Boolean(env.WSL_DISTRO_NAME) ||
    Boolean(env.WSL_INTEROP)
  if (!isWsl) {
    return false
  }
  try {
    const status = readFile(hooks.procSelfStatusPath ?? PROC_SELF_STATUS_PATH, 'utf8')
    if (!TOP_LEVEL_NSPID_RE.test(status)) {
      return false
    }
    const rootDev = statDev(hooks.rootPath ?? '/')
    if (statDev(dataDir) !== rootDev) {
      return false
    }
    if (sourcePath && statDev(sourcePath) !== rootDev) {
      return false
    }
    return true
  } catch {
    return false
  }
}
