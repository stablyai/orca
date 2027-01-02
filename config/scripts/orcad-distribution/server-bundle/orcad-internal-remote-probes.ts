import { constants, closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { createConnection } from 'node:net'
import process from 'node:process'
import { orcadLockPidWasReused } from './orcad-lock-reused-pid'
import { ORCAD_STOP_REQUESTS_CAPABILITY } from '../../../../src/shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import {
  ORCAD_STDIO_BRIDGE_READY,
  ORCAD_STDIO_BRIDGE_REFUSED
} from '../../../../src/main/managed-server/lifecycle/stdio-bridge/orcad-stdio-bridge-script'

const OWNER_RECORD_MAX_BYTES = 64 * 1024
const READINESS_MAX_BYTES = 256 * 1024
const HALF_CLOSE_GRACE_MS = 30_000
const LINUX_MACHINE_ID_PATH = '/etc/machine-id'
const LINUX_BOOT_ID_PATH = '/proc/sys/kernel/random/boot_id'

/** Mirrors `orcadStdioBridge(port, 'raw')` for AOT `orcad` binaries without `BUN_BE_BUN=1`. */
export function runOrcadInternalStdioBridge(portArg: string | undefined): void {
  const port = Number(portArg)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    process.stderr.write(`Invalid stdio-bridge port: ${String(portArg)}\n`)
    process.exit(1)
  }
  const out = process.stdout
  const exitClean = () => out.write('', () => process.exit(0))
  out.on('error', () => process.exit(0))
  let connected = false
  const socket = createConnection({ host: '127.0.0.1', port, noDelay: true })
  socket.on('error', (error: NodeJS.ErrnoException) => {
    if (!connected) {
      out.write(`${ORCAD_STDIO_BRIDGE_REFUSED} ${String(error.code || 'ERROR')}\n`, () =>
        process.exit(0)
      )
    }
  })
  socket.on('close', () => {
    if (connected) {
      exitClean()
    }
  })
  socket.on('connect', () => {
    connected = true
    out.write(`${ORCAD_STDIO_BRIDGE_READY}\n`)
    const input = process.stdin
    input.on('end', () => {
      socket.end()
      setTimeout(() => socket.destroy(), HALF_CLOSE_GRACE_MS).unref()
    })
    input.pipe(socket, { end: false })
    socket.pipe(out, { end: false })
  })
}

/** Mirrors `readRuntimePid` in `orcad-remote-process-control.ts` without `BUN_BE_BUN=1`. */
export function runOrcadInternalReadReadinessPid(readinessPath: string | undefined): void {
  if (!readinessPath) {
    process.exit(1)
  }
  let fd: number | undefined
  try {
    fd = openSync(readinessPath, 'r')
    const buffer = Buffer.alloc(READINESS_MAX_BYTES)
    let bytes = 0
    while (bytes < READINESS_MAX_BYTES) {
      const count = readSync(fd, buffer, bytes, READINESS_MAX_BYTES - bytes, null)
      if (count <= 0) {
        break
      }
      bytes += count
    }
    let health: Record<string, unknown> | null = null
    for (const line of buffer.subarray(0, bytes).toString('utf8').split('\n')) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{')) {
        continue
      }
      try {
        const candidate: unknown = JSON.parse(trimmed)
        if (
          typeof candidate === 'object' &&
          candidate !== null &&
          'type' in candidate &&
          candidate.type === 'orca_server_ready'
        ) {
          const candidateHealth = 'health' in candidate ? candidate.health : null
          if (typeof candidateHealth === 'object' && candidateHealth !== null) {
            health = Object.fromEntries(Object.entries(candidateHealth))
          }
          break
        }
      } catch {
        // Ignore stray or truncated lines around the readiness JSON payload.
      }
    }
    const pid = health?.pid ?? null
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1) {
      process.exit(1)
    }
    const mode = health?.stopRequests === ORCAD_STOP_REQUESTS_CAPABILITY ? 'request' : 'signal'
    process.stdout.write(`${String(pid)}:${mode}`)
  } catch {
    process.exit(1)
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Best-effort descriptor cleanup.
      }
    }
  }
}

type OwnerRecord = {
  pid?: unknown
  machineIdentity?: unknown
  bootId?: unknown
  linuxStartTicks?: unknown
  linuxPidNs?: unknown
  startedAtMs?: unknown
  acquiredAt?: unknown
  startedAt?: unknown
}

/** Mirrors `buildPosixOwnerAdmissionProbeScript` without `BUN_BE_BUN=1`. */
export function runOrcadInternalOwnerAdmission(ownersJson: string | undefined): void {
  let owners: { name: string; path: string }[]
  try {
    owners = JSON.parse(ownersJson ?? '[]')
  } catch {
    process.stdout.write('UNVERIFIABLE owner-list\n', () => process.exit(0))
    return
  }
  const invalid = (owner: { name: string }) => `UNVERIFIABLE ${owner.name}`
  const readHostMachineId = (): string | null => {
    try {
      const value = readFileSync(LINUX_MACHINE_ID_PATH, 'utf8').trim()
      return /^[a-f0-9]{32}$/.test(value) && !/^0+$/.test(value) ? value : null
    } catch {
      return null
    }
  }
  const readHostBootId = (): string | null => {
    try {
      return readFileSync(LINUX_BOOT_ID_PATH, 'utf8').trim() || null
    } catch {
      return null
    }
  }
  const hostMachineId = readHostMachineId()
  const hostBootId = readHostBootId()

  let gone: OwnerRecord | null = null

  const probe = (owner: { name: string; path: string }): string | null => {
    let fd: number | undefined
    try {
      const noFollow = constants.O_NOFOLLOW
      if (typeof noFollow !== 'number') {
        return invalid(owner)
      }
      fd = openSync(owner.path, constants.O_RDONLY | noFollow)
      const before = fstatSync(fd)
      if (!before.isFile() || before.size > OWNER_RECORD_MAX_BYTES) {
        return invalid(owner)
      }
      const buffer = Buffer.alloc(OWNER_RECORD_MAX_BYTES + 1)
      let bytes = 0
      while (bytes < buffer.length) {
        const count = readSync(fd, buffer, bytes, buffer.length - bytes, bytes)
        if (count === 0) {
          break
        }
        bytes += count
      }
      const after = fstatSync(fd)
      if (
        bytes > OWNER_RECORD_MAX_BYTES ||
        bytes !== after.size ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs
      ) {
        return invalid(owner)
      }
      const record: OwnerRecord = JSON.parse(buffer.subarray(0, bytes).toString('utf8'))
      const pid = record?.pid
      if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
        return invalid(owner)
      }
      const recMachine =
        typeof record?.machineIdentity === 'string' && record.machineIdentity
          ? record.machineIdentity
          : null
      if (recMachine && hostMachineId) {
        if (recMachine !== hostMachineId) {
          return invalid(owner)
        }
        if (
          typeof record?.bootId === 'string' &&
          record.bootId &&
          hostBootId &&
          hostBootId !== record.bootId
        ) {
          return null
        }
        if (orcadLockPidWasReused(pid, record, after.mtimeMs, hostBootId)) {
          gone = record
          return null
        }
      }
      // The runtime file of the same dead server holds no start time of its own.
      if (gone?.pid === pid && orcadLockPidWasReused(pid, gone, after.mtimeMs, hostBootId)) {
        return null
      }
      const rawStart =
        typeof record?.acquiredAt === 'string' && record.acquiredAt
          ? record.acquiredAt
          : typeof record?.startedAt === 'string'
            ? record.startedAt
            : ''
      const startToken = rawStart && !/\s/.test(rawStart) ? ` ${rawStart}` : ''
      try {
        process.kill(pid, 0)
        return `LIVE ${owner.name} ${String(pid)}${startToken}`
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException | null)?.code
        if (code === 'ESRCH') {
          return null
        }
        if (code === 'EPERM') {
          return `LIVE ${owner.name} ${String(pid)}${startToken}`
        }
        return invalid(owner)
      }
    } catch (error: unknown) {
      return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? null : invalid(owner)
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch {
          // Best-effort descriptor cleanup.
        }
      }
    }
  }

  for (const owner of owners) {
    const result = probe(owner)
    if (result) {
      process.stdout.write(`${result}\n`, () => process.exit(0))
      return
    }
  }
  process.stdout.write('CLEAR\n', () => process.exit(0))
}
