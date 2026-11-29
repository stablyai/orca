// OS kernel verification of who owns the client side of an ESTABLISHED loopback TCP socket.
import { runProcess } from '@orca/process-host'
import { readdir, readFile, readlink } from 'node:fs/promises'
import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import { loadWindowsSecurityAsync } from '../../shared/secure-storage/windows-security-addon'
import { parseProcNetTcpEndpoint, parseProcNetTcpRows } from '../ports/linux-proc-net-tcp-rows'

const PEER_LOOKUP_TIMEOUT_MS = 3_000

/** Parses `lsof -F pn` output for the client->server loopback connection on macOS. */
export function parseDarwinLsofTcpClientPid(
  output: string,
  clientPort: number,
  serverPort: number,
  selfPid = process.pid
): number | null {
  if (
    !Number.isSafeInteger(clientPort) ||
    clientPort <= 0 ||
    !Number.isSafeInteger(serverPort) ||
    serverPort <= 0
  ) {
    return null
  }
  const v4Pair = `127.0.0.1:${clientPort}->127.0.0.1:${serverPort}`
  const v4MappedPair = `[::ffff:127.0.0.1]:${clientPort}->[::ffff:127.0.0.1]:${serverPort}`
  const matchedPids = new Set<number>()
  let currentPid: number | null = null
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine) {
      continue
    }
    if (rawLine.startsWith('p')) {
      const parsed = Number.parseInt(rawLine.slice(1), 10)
      currentPid = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
      continue
    }
    if (rawLine.startsWith('n') && currentPid !== null && currentPid !== selfPid) {
      const endpointPair = rawLine.slice(1).trim()
      if (endpointPair === v4Pair || endpointPair === v4MappedPair) {
        matchedPids.add(currentPid)
      }
    }
  }
  return matchedPids.size === 1 ? [...matchedPids][0]! : null
}

/** Finds the unique Linux `/proc/net/tcp{,6}` client socket inode for `127.0.0.1:clientPort -> 127.0.0.1:serverPort`. */
export function findLinuxLoopbackClientInode(
  procNetTcpContent: string,
  clientPort: number,
  serverPort: number,
  expectedUid?: number
): number | null {
  if (
    !Number.isSafeInteger(clientPort) ||
    clientPort <= 0 ||
    !Number.isSafeInteger(serverPort) ||
    serverPort <= 0
  ) {
    return null
  }
  const matchedInodes = new Set<number>()
  for (const row of parseProcNetTcpRows(procNetTcpContent)) {
    if (row.state !== '01' || row.inode <= 0) {
      continue
    }
    if (expectedUid !== undefined && row.uid !== expectedUid) {
      continue
    }
    const local = parseProcNetTcpEndpoint(row.localAddress)
    const remote = parseProcNetTcpEndpoint(row.remoteAddress)
    if (
      local?.host === '127.0.0.1' &&
      local.port === clientPort &&
      remote?.host === '127.0.0.1' &&
      remote.port === serverPort
    ) {
      matchedInodes.add(row.inode)
    }
  }
  return matchedInodes.size === 1 ? [...matchedInodes][0]! : null
}

async function resolveWindowsPeerPid(
  clientPort: number,
  serverPort: number,
  signal?: AbortSignal
): Promise<number | null> {
  if (signal?.aborted) {
    return null
  }
  const security = await loadWindowsSecurityAsync()
  if ('error' in security || signal?.aborted) {
    return null
  }
  const owner = await security.addon
    .tcpClientOwnerAsync('127.0.0.1', clientPort, '127.0.0.1', serverPort)
    .catch(() => null)
  if (signal?.aborted || !owner || 'error' in owner || owner.sid !== security.userSid) {
    return null
  }
  return Number.isSafeInteger(owner.pid) && owner.pid > 1 && owner.pid !== process.pid
    ? owner.pid
    : null
}

async function resolveDarwinPeerPid(
  clientPort: number,
  serverPort: number,
  signal?: AbortSignal
): Promise<number | null> {
  if (signal?.aborted) {
    return null
  }
  try {
    const result = await runProcess({
      program: 'lsof',
      args: [
        ...LSOF_NONBLOCKING_ARGS,
        '-nP',
        '-a',
        `-i4TCP@127.0.0.1:${serverPort}`,
        '-sTCP:ESTABLISHED',
        '-F',
        'pn'
      ],
      timeoutMs: PEER_LOOKUP_TIMEOUT_MS,
      signal
    })
    if (signal?.aborted || result.timedOut || result.code !== 0) {
      return null
    }
    return parseDarwinLsofTcpClientPid(result.stdout, clientPort, serverPort)
  } catch {
    return null
  }
}

async function readLinuxClientInode(
  clientPort: number,
  serverPort: number,
  signal?: AbortSignal
): Promise<number | null> {
  const expectedUid = typeof process.getuid === 'function' ? process.getuid() : undefined
  for (const procPath of ['/proc/net/tcp', '/proc/net/tcp6']) {
    if (signal?.aborted) {
      return null
    }
    try {
      const content = await readFile(procPath, 'utf8')
      if (signal?.aborted) {
        return null
      }
      const inode = findLinuxLoopbackClientInode(content, clientPort, serverPort, expectedUid)
      if (inode !== null) {
        return inode
      }
    } catch {
      // Try next proc table.
    }
  }
  return null
}

async function resolveLinuxPeerPid(
  clientPort: number,
  serverPort: number,
  signal?: AbortSignal
): Promise<number | null> {
  const inode = await readLinuxClientInode(clientPort, serverPort, signal)
  if (inode === null || signal?.aborted) {
    return null
  }
  const targetSocketLink = `socket:[${inode}]`
  const matchedPids = new Set<number>()
  let procEntries: string[]
  try {
    procEntries = await readdir('/proc')
  } catch {
    return null
  }
  for (const entry of procEntries) {
    if (signal?.aborted) {
      return null
    }
    if (!/^\d+$/.test(entry)) {
      continue
    }
    const pid = Number.parseInt(entry, 10)
    if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) {
      continue
    }
    let fds: string[]
    try {
      fds = await readdir(`/proc/${pid}/fd`)
    } catch {
      continue
    }
    for (const fd of fds) {
      if (signal?.aborted) {
        return null
      }
      try {
        if ((await readlink(`/proc/${pid}/fd/${fd}`)) === targetSocketLink) {
          matchedPids.add(pid)
          break
        }
      } catch {
        // Ignore racing or unreadable fds.
      }
    }
  }
  return signal?.aborted ? null : matchedPids.size === 1 ? [...matchedPids][0]! : null
}

export async function resolveLoopbackTcpClientPid(
  clientPort: number,
  serverPort: number,
  signal?: AbortSignal
): Promise<number | null> {
  if (signal?.aborted) {
    return null
  }
  if (process.platform === 'win32') {
    return resolveWindowsPeerPid(clientPort, serverPort, signal)
  }
  if (process.platform === 'darwin') {
    return resolveDarwinPeerPid(clientPort, serverPort, signal)
  }
  if (process.platform === 'linux') {
    return resolveLinuxPeerPid(clientPort, serverPort, signal)
  }
  return null
}
