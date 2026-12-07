// Probe POSIX PID liveness, host locality, and process incarnation in one remote shell command.
import {
  findTransport,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { parseLinuxStartTicks } from '../../agent-hooks/installation/locking/managed-hook-owner-identity'
import { posixProcessAliveShellFunction } from '../install/orcad-remote-host-support'

const LINUX_MACHINE_ID_PATTERN = /^[a-f0-9]{32}$/u

export type ParsedRuntimeMetadataEndpoint = {
  pid: number
  boundEndpoint: string | null
  boundPort: number | null
  startedAt: number | null
}

function parseWebSocketPort(endpoint: string): number | null {
  try {
    const parsed = new URL(endpoint)
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return null
    }
    const port = Number(parsed.port)
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
  } catch {
    return null
  }
}

function findWebSocketTransportEndpoint(record: Record<string, unknown>): string | null {
  if (Array.isArray(record.transports)) {
    const validTransports = record.transports.filter(
      (entry): entry is RuntimeMetadata['transports'][number] =>
        Boolean(entry && typeof entry === 'object')
    )
    const ws = findTransport(
      { ...record, transports: validTransports } as RuntimeMetadata,
      'websocket'
    )
    return ws && typeof ws.endpoint === 'string' ? ws.endpoint : null
  }
  const legacy = record.transport
  if (legacy && typeof legacy === 'object') {
    const ws = findTransport(
      { ...record, transports: undefined } as unknown as RuntimeMetadata,
      'websocket'
    )
    return ws && typeof ws.endpoint === 'string' ? ws.endpoint : null
  }
  return null
}

export function parseRuntimeMetadataEndpoint(raw: string): ParsedRuntimeMetadataEndpoint | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  const record = parsed as Record<string, unknown>
  const pid = record.pid
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) {
    return null
  }
  const endpoint = findWebSocketTransportEndpoint(record)
  const boundPort = endpoint ? parseWebSocketPort(endpoint) : null
  const startedAt =
    typeof record.startedAt === 'number' &&
    Number.isFinite(record.startedAt) &&
    record.startedAt > 0
      ? record.startedAt
      : null
  return {
    pid,
    boundEndpoint: boundPort !== null ? endpoint : null,
    boundPort,
    startedAt
  }
}

export type OrcadPidLiveness = 'LIVE' | 'DEAD' | 'UNKNOWN'

export type OrcadPidProbe = {
  liveness: OrcadPidLiveness
  startedAtMs?: number | null
  linuxStartTicks?: string | null
  bootId?: string | null
  ownerUid?: number | null
  platform?: NodeJS.Platform
}

export type PosixPidAndHostIdentityProbe = OrcadPidProbe & {
  hostMachineId: string | null
  hostBootId: string | null
}

function parseRemotePlatform(value: string): NodeJS.Platform | undefined {
  if (value === 'Linux') {
    return 'linux'
  }
  if (value === 'Darwin') {
    return 'darwin'
  }
  return undefined
}

function parseUtcLstartMs(value: string): number | null {
  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }
  const parsed = Date.parse(`${trimmed} UTC`)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

export function posixPidAndHostIdentityProbeCommand(pid: number): string {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error(`orcad_probe_pid_invalid:${String(pid)}`)
  }
  const target = String(pid)
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    `printf 'UNAME=%s\\n' "$(uname -s 2>/dev/null | tr -d ' \\t\\r\\n')";`,
    `printf 'MACHINE=%s\\n' "$(cat /etc/machine-id 2>/dev/null | tr -d ' \\t\\r\\n')";`,
    `printf 'BOOT=%s\\n' "$(cat /proc/sys/kernel/random/boot_id 2>/dev/null | tr -d ' \\t\\r\\n')";`,
    `if orcad_alive ${target}; then`,
    `echo STATE=LIVE;`,
    `if [ -r /proc/${target}/stat ]; then`,
    `printf 'STAT=%s\\n' "$(tr '\\n' ' ' < /proc/${target}/stat 2>/dev/null)";`,
    `printf 'BTIME=%s\\n' "$(sed -n 's/^btime //p' /proc/stat 2>/dev/null | head -n 1)";`,
    `printf 'CLK_TCK=%s\\n' "$(getconf CLK_TCK 2>/dev/null | tr -d ' \\t\\r\\n')";`,
    `fi;`,
    `printf 'UID=%s\\n' "$(ps -o uid= -p ${target} 2>/dev/null | tr -d ' \\t\\r\\n')";`,
    `printf 'LSTART=%s\\n' "$(TZ=UTC LC_ALL=C ps -p ${target} -o lstart= 2>/dev/null)";`,
    `else echo STATE=DEAD; fi`
  ].join(' ')
}

export function parsePosixPidAndHostIdentityProbe(output: string): PosixPidAndHostIdentityProbe {
  let hostMachineId: string | null = null
  let hostBootId: string | null = null
  let liveness: OrcadPidLiveness = 'UNKNOWN'
  let platform: NodeJS.Platform | undefined
  let linuxStartTicks: string | null = null
  let btimeSeconds: number | null = null
  let clkTck: number | null = null
  let ownerUid: number | null = null
  let lstartMs: number | null = null
  for (const rawLine of output.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line.startsWith('UNAME=')) {
      platform = parseRemotePlatform(line.slice('UNAME='.length).trim())
    } else if (line.startsWith('MACHINE=')) {
      const value = line.slice('MACHINE='.length).trim()
      hostMachineId = LINUX_MACHINE_ID_PATTERN.test(value) && !/^0+$/u.test(value) ? value : null
    } else if (line.startsWith('BOOT=')) {
      const value = line.slice('BOOT='.length).trim()
      hostBootId = value.length > 0 ? value : null
    } else if (line.startsWith('STATE=')) {
      const value = line.slice('STATE='.length).trim()
      liveness = value === 'LIVE' || value === 'DEAD' ? value : 'UNKNOWN'
    } else if (line.startsWith('STAT=')) {
      const parsed = parseLinuxStartTicks(line.slice('STAT='.length))
      linuxStartTicks = parsed && /^\d+$/u.test(parsed) ? parsed : null
    } else if (line.startsWith('BTIME=')) {
      const value = Number(line.slice('BTIME='.length).trim())
      btimeSeconds = Number.isFinite(value) && value > 0 ? value : null
    } else if (line.startsWith('CLK_TCK=')) {
      const value = Number(line.slice('CLK_TCK='.length).trim())
      clkTck = Number.isFinite(value) && value > 0 ? value : null
    } else if (line.startsWith('UID=')) {
      const raw = line.slice('UID='.length).trim()
      const value = /^\d+$/u.test(raw) ? Number(raw) : Number.NaN
      ownerUid = Number.isSafeInteger(value) ? value : null
    } else if (line.startsWith('LSTART=')) {
      lstartMs = parseUtcLstartMs(line.slice('LSTART='.length))
    }
  }
  const procStartedAtMs =
    linuxStartTicks && btimeSeconds !== null && clkTck !== null
      ? btimeSeconds * 1000 + (Number(linuxStartTicks) / clkTck) * 1000
      : null
  return {
    hostMachineId,
    hostBootId,
    liveness,
    startedAtMs: procStartedAtMs ?? lstartMs,
    linuxStartTicks,
    bootId: hostBootId,
    ownerUid,
    ...(platform ? { platform } : {})
  }
}
