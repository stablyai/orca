import { readFile, readlink } from 'node:fs/promises'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import type { RegisteredPty } from '../memory/pty-registry'
import { hasRegisteredPtyWithPid, listRegisteredPtys } from '../memory/pty-registry'
import { LSOF_NONBLOCKING_ARGS } from '#shared/process-observation/lsof-nonblocking-args'
import { getProcessOutputFields } from '#shared/process-observation/process-output-field-scanner'
import { loadWindowsProcessMetadata } from './windows-listener-metadata'
import { runPortScanCommand } from './port-scan-command-client'
import { parseDarwinNetstatListeners } from './darwin-netstat-listeners'
import { loadDarwinProcessMetadata } from './darwin-process-metadata'
import {
  partitionListenersNeedingMetadata,
  recallListenerMetadata,
  rememberListenerMetadata,
  shouldSkipMetadataCommands,
  type PlatformListeningPortScan,
  type ProcessMetadata,
  type RawListeningPort,
  type WorkspacePortScanOptions
} from './local-workspace-port-scan-state'
import { dedupeRawPorts, parseAddressWithPort } from './local-workspace-port-address'
import { parseProcNetTcp, type ProcNetListener } from './linux-proc-net-listeners'
import { resolveLinuxSocketOwners } from './linux-socket-owners'
import {
  findOwningTerminalPty,
  parseLinuxProcStatPpid,
  terminalsByRootPid,
  type AncestorProcessRow
} from './listener-terminal-pty'

export function parseLsofListeningOutput(output: string): RawListeningPort[] {
  const ports: RawListeningPort[] = []
  let pid: number | undefined
  let processName: string | undefined
  let socketId: string | undefined

  for (const line of output.split('\n')) {
    const tag = line[0]
    const value = line.slice(1)
    if (tag === 'p') {
      const parsedPid = Number.parseInt(value, 10)
      pid = Number.isFinite(parsedPid) ? parsedPid : undefined
      processName = socketId = undefined
    } else if (tag === 'c') {
      processName = value
    } else if (tag === 'f') {
      socketId = undefined // A file record lacking d must not inherit the preceding socket identity.
    } else if (tag === 'd') {
      socketId = value || undefined
    } else if (tag === 'n') {
      const parsed = parseAddressWithPort(value)
      if (parsed) {
        ports.push({ pid, processName, ...(socketId ? { socketId } : {}), ...parsed })
      }
    }
  }

  return dedupeRawPorts(ports)
}

// Why: netstat localizes the state column (ABHÖREN on German Windows); only TCP listeners have a wildcard foreign address.
const NETSTAT_LISTENER_FOREIGN_ADDRESSES = new Set(['0.0.0.0:0', '[::]:0'])

export function parseNetstatListeningOutput(output: string): RawListeningPort[] {
  const ports: RawListeningPort[] = []
  // Find the next candidate listener, then slice just that row.
  let offset = 0
  let marker = output.indexOf(':0 ')
  while (marker !== -1) {
    const newline = output.indexOf('\n', offset)
    const end = newline === -1 ? output.length : newline
    if (end < marker) {
      offset = end + 1
      continue
    }
    const line = output.slice(offset, end)
    offset = end + 1
    marker = output.indexOf(':0 ', offset)
    const fields = getProcessOutputFields(line, 8)
    if (
      fields.length < 5 ||
      fields[0].toUpperCase() !== 'TCP' ||
      !NETSTAT_LISTENER_FOREIGN_ADDRESSES.has(fields[2])
    ) {
      continue
    }
    const parsed = parseAddressWithPort(fields[1])
    if (!parsed) {
      continue
    }
    const pid = Number.parseInt(fields.at(-1) ?? '', 10)
    ports.push({ ...parsed, pid: Number.isFinite(pid) ? pid : undefined })
  }
  // Why: a server bound to "localhost" listens on 127.0.0.1 and ::1; keep one row per pid+port like the IPv4-only scan did.
  if (!ports.some((port) => port.host.includes(':'))) {
    return dedupeRawPorts(ports)
  }
  const ipv4Listeners = new Set<string>()
  for (const port of ports) {
    if (!port.host.includes(':')) {
      ipv4Listeners.add(`${port.pid}:${port.port}`)
    }
  }
  return dedupeRawPorts(
    ports.filter(
      (port) => !port.host.includes(':') || !ipv4Listeners.has(`${port.pid}:${port.port}`)
    )
  )
}

export async function scanPlatformListeningPorts(
  options: WorkspacePortScanOptions
): Promise<PlatformListeningPortScan> {
  const scan = await dispatchPlatformListeningPortScan(options)
  if (scan.metadataAvailable) {
    rememberListenerMetadata(scan.ports)
    return scan
  }
  return process.platform === 'darwin'
    ? scan
    : { ...scan, ports: scan.ports.map(recallListenerMetadata) }
}

async function dispatchPlatformListeningPortScan(
  options: WorkspacePortScanOptions
): Promise<PlatformListeningPortScan> {
  if (process.platform === 'linux') {
    return scanLinuxProcPorts(options)
  }
  if (process.platform === 'darwin') {
    return scanDarwinLsofPorts(options)
  }
  if (process.platform === 'win32') {
    return scanWindowsNetstatPorts(options)
  }
  throw new Error(`Port scanning is not supported on ${process.platform}`)
}

let darwinAttributionFailed = false

async function scanDarwinLsofPorts(
  options: WorkspacePortScanOptions
): Promise<PlatformListeningPortScan> {
  const readFallback = () =>
    runPortScanCommand('/usr/sbin/netstat', ['-aln', '-p', 'tcp'], 'listeners').catch(() => null)
  const deferFallback =
    !options.requireMetadata &&
    options.deadline === undefined &&
    !darwinAttributionFailed &&
    (process.env.ORCA_MACOS_DEFER_PORT_NETSTAT ?? '1') === '1'
  let listeners = options.requireMetadata || deferFallback ? null : await readFallback()
  try {
    const { stdout, spawnMs } = await runPortScanCommand(
      '/usr/sbin/lsof',
      [
        '-O',
        ...LSOF_NONBLOCKING_ARGS,
        '-nP',
        '-iTCP',
        '-sTCP:LISTEN',
        '-F',
        // Socket identity distinguishes PID reuse on the same port for metadata caching.
        'pcnd'
      ],
      'attribution',
      undefined,
      options.deadline
    )
    const ports = parseLsofListeningOutput(stdout)
    if (shouldSkipMetadataCommands(spawnMs, options)) {
      return { ports: ports.map(recallListenerMetadata), metadataAvailable: false }
    }
    // Reuse unchanged listener metadata to avoid the two expensive follow-up commands.
    const { hydrated, pidsNeedingMetadata } = partitionListenersNeedingMetadata(ports, options)
    if (pidsNeedingMetadata.size === 0) {
      return { ports: hydrated, metadataAvailable: true }
    }
    const metadata = await loadDarwinProcessMetadata(pidsNeedingMetadata, options.deadline)
    return {
      ports: hydrated.map((port) => ({ ...metadata.get(port.pid ?? -1), ...port })),
      metadataAvailable: true
    }
  } catch (error) {
    if (deferFallback) {
      // After any attribution failure, prefetch the fallback again for the rest of this session.
      darwinAttributionFailed = true
      listeners = await readFallback()
    }
    if (!listeners) {
      throw error
    }
    try {
      return { ports: parseDarwinNetstatListeners(listeners.stdout), metadataAvailable: false }
    } catch (parseError) {
      // A malformed deferred reply must not mask an attribution timeout and skip backoff.
      throw deferFallback ? error : parseError
    }
  }
}

async function scanWindowsNetstatPorts(
  options: WorkspacePortScanOptions
): Promise<PlatformListeningPortScan> {
  // Why: `-p tcp` omits IPv6 sockets and netstat accepts one protocol, so list all and filter TCP rows.
  const { stdout, spawnMs } = await runPortScanCommand(
    windowsSystem32Binary('netstat.exe'),
    ['-ano'],
    undefined,
    undefined,
    options.deadline
  )
  const ports = parseNetstatListeningOutput(stdout)
  if (shouldSkipMetadataCommands(spawnMs, options)) {
    return { ports, metadataAvailable: false }
  }
  const metadata = await loadWindowsProcessMetadata(
    new Set(ports.flatMap((p) => (p.pid ? [p.pid] : []))),
    options.requireMetadata
  )
  return {
    ports: ports.map((port) => ({ ...metadata.get(port.pid ?? -1), ...port })),
    metadataAvailable: true
  }
}

async function scanLinuxProcPorts(
  options: WorkspacePortScanOptions
): Promise<PlatformListeningPortScan> {
  const ownUid = process.getuid?.()
  const [tcp4, tcp6] = await Promise.all([
    readProcNet('/proc/net/tcp', ownUid),
    readProcNet('/proc/net/tcp6', ownUid)
  ])
  const sockets = [...tcp4, ...tcp6]
  const inodeToPid = await resolveLinuxSocketOwners(
    new Set(sockets.map((socket) => socket.inode)),
    {
      requireExact: options.requireMetadata
    }
  )
  const metadata = new Map<number, ProcessMetadata>()
  const rawPorts: RawListeningPort[] = []
  const terminalsByPid = hasRegisteredPtyWithPid()
    ? terminalsByRootPid(listRegisteredPtys())
    : undefined

  for (const socket of sockets) {
    const pid = inodeToPid.get(socket.inode)
    if (pid != null && !metadata.has(pid)) {
      metadata.set(pid, await loadLinuxProcessMetadata(pid, terminalsByPid))
    }
    rawPorts.push({
      host: socket.host,
      port: socket.port,
      socketId: String(socket.inode),
      pid,
      ...metadata.get(pid ?? -1)
    })
  }

  return { ports: dedupeRawPorts(rawPorts), metadataAvailable: true }
}

async function readProcNet(
  filePath: string,
  ownUid: number | undefined
): Promise<ProcNetListener[]> {
  try {
    return parseProcNetTcp(await readFile(filePath, 'utf-8'), ownUid)
  } catch {
    return []
  }
}

async function loadLinuxProcessMetadata(
  pid: number,
  terminalsByPid?: ReadonlyMap<number, RegisteredPty>
): Promise<ProcessMetadata> {
  const [comm, cmdline, cwd] = await Promise.all([
    readTextIfAvailable(`/proc/${pid}/comm`),
    readTextIfAvailable(`/proc/${pid}/cmdline`),
    readlink(`/proc/${pid}/cwd`).catch(() => undefined)
  ])
  const terminalPtyId = terminalsByPid ? await findLinuxOwningPtyId(pid, terminalsByPid) : undefined
  return {
    processName: comm?.trim() || undefined,
    commandLine: cmdline?.split('\u0000').join(' ').trim() || undefined,
    cwd,
    ...(terminalPtyId !== undefined ? { terminalPtyId } : {})
  }
}

async function findLinuxOwningPtyId(
  startPid: number,
  terminalsByPid: ReadonlyMap<number, RegisteredPty>
): Promise<string | undefined> {
  const rowsByPid = new Map<number, AncestorProcessRow>()
  let current: number | null = startPid
  for (let depth = 0; depth < 64 && current !== null; depth++) {
    const stat = await readTextIfAvailable(`/proc/${current}/stat`)
    const ppid = stat ? parseLinuxProcStatPpid(stat) : null
    if (ppid === null) {
      break
    }
    rowsByPid.set(current, { pid: current, ppid })
    if (terminalsByPid.has(current) || current === ppid) {
      break
    }
    current = ppid
  }
  return findOwningTerminalPty({
    startPid,
    rowsByPid,
    terminalsByPid,
    requireStartTimes: false
  })?.ptyId
}

async function readTextIfAvailable(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, 'utf-8')
  } catch {
    return undefined
  }
}
