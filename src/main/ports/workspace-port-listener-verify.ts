import { readdir, readFile, readlink } from 'node:fs/promises'
import { darwinListenerVerifier } from './darwin-listener-verify'
import { parseProcNetTcp, type ProcNetListener } from './linux-proc-net-listeners'

export type VerifyPortListenerInput = {
  port: number
  pid?: number
  socketId?: string
  signal?: AbortSignal
}

const MAX_SOCKET_ID_LENGTH = 64
const MAX_LINUX_PROC_FDS = 4096
const LINUX_FD_READ_BATCH = 32

function isValidPid(pid: number | undefined): pid is number {
  return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff
}

function isValidSocketId(socketId: string | undefined): socketId is string {
  return (
    typeof socketId === 'string' && socketId.length > 0 && socketId.length <= MAX_SOCKET_ID_LENGTH
  )
}

export function isValidListenerIdentity(
  pid: number | undefined,
  socketId: string | undefined
): boolean {
  return isValidPid(pid) && isValidSocketId(socketId)
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

/** Fast-path proof that a scanned listener still owns `port`; false falls back to verifyListener. */
export async function verifyPortListenerIdentity(input: VerifyPortListenerInput): Promise<boolean> {
  const { port, pid, socketId, signal } = input
  if (signal?.aborted || !Number.isInteger(port) || port < 1 || port > 65535) {
    return false
  }
  if (!isValidPid(pid) || !isValidSocketId(socketId)) {
    return false
  }
  if (process.platform === 'linux') {
    return verifyLinuxListener(port, pid, socketId, signal)
  }
  if (process.platform === 'darwin') {
    return darwinListenerVerifier.verify(port, pid, socketId, signal)
  }
  return false
}

type LinuxTableEntry = {
  aborted: boolean
  resolve: (listeners: readonly ProcNetListener[] | null) => void
}

let linuxTableDraining = false
let linuxTablePending: LinuxTableEntry[] = []

function readFreshLinuxTcpListeners(
  signal?: AbortSignal
): Promise<readonly ProcNetListener[] | null> {
  if (signal?.aborted) {
    return Promise.resolve(null)
  }
  return new Promise<readonly ProcNetListener[] | null>((resolve) => {
    let settled = false
    const entry: LinuxTableEntry = {
      aborted: false,
      resolve: (listeners) => finish(listeners)
    }
    const finish = (listeners: readonly ProcNetListener[] | null): void => {
      if (settled) {
        return
      }
      settled = true
      signal?.removeEventListener('abort', onAbort)
      resolve(listeners)
    }
    const onAbort = (): void => {
      entry.aborted = true
      finish(null)
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    // Never join an already-started read (it may predate this icon fetch); coalesce pending reads.
    linuxTablePending.push(entry)
    if (!linuxTableDraining) {
      linuxTableDraining = true
      void drainLinuxTableQueue()
    }
  })
}

async function drainLinuxTableQueue(): Promise<void> {
  try {
    while (linuxTablePending.length > 0) {
      const batch = linuxTablePending.filter((entry) => !entry.aborted)
      linuxTablePending = []
      if (batch.length === 0) {
        continue
      }
      let listeners: readonly ProcNetListener[] | null = null
      try {
        listeners = await readProcNetAllListeners()
      } catch {
        listeners = null
      }
      for (const entry of batch) {
        entry.resolve(listeners)
      }
    }
  } finally {
    linuxTableDraining = false
  }
}

async function readProcNetAllListeners(): Promise<readonly ProcNetListener[] | null> {
  // Omit ownUid filtering so conflicting listeners owned by another user on `port` are visible.
  const [tcp4, tcp6] = await Promise.all([
    readFile('/proc/net/tcp', 'utf-8').then(
      (content) => ({ ok: true as const, rows: parseProcNetTcp(content, undefined) }),
      () => ({ ok: false as const, rows: [] })
    ),
    readFile('/proc/net/tcp6', 'utf-8').then(
      (content) => ({ ok: true as const, rows: parseProcNetTcp(content, undefined) }),
      (error) => ({
        ok: errorCode(error) === 'ENOENT',
        rows: []
      })
    )
  ])
  if (!tcp4.ok || !tcp6.ok) {
    return null
  }
  return [...tcp4.rows, ...tcp6.rows]
}

async function verifyLinuxListener(
  port: number,
  pid: number,
  socketId: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (!/^[1-9]\d*$/.test(socketId)) {
    return false
  }
  const inode = Number(socketId)
  if (!Number.isSafeInteger(inode) || inode <= 0) {
    return false
  }
  const allListeners = await readFreshLinuxTcpListeners(signal)
  if (!allListeners || signal?.aborted) {
    return false
  }
  const listenersOnPort = allListeners.filter((row) => row.port === port)
  if (!listenersOnPort.some((row) => row.inode === inode)) {
    return false
  }

  let fds: string[]
  try {
    fds = await readdir(`/proc/${pid}/fd`)
  } catch {
    return false
  }
  if (signal?.aborted || fds.length > MAX_LINUX_PROC_FDS) {
    return false
  }

  const neededInodes = new Set(listenersOnPort.map((row) => row.inode))
  const ownedInodes = new Set<number>()
  for (let i = 0; i < fds.length; i += LINUX_FD_READ_BATCH) {
    if (signal?.aborted) {
      return false
    }
    const slice = fds.slice(i, i + LINUX_FD_READ_BATCH)
    const links = await Promise.all(
      slice.map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => null))
    )
    if (signal?.aborted) {
      return false
    }
    for (const target of links) {
      if (!target) {
        continue
      }
      const match = /^socket:\[(\d+)\]$/.exec(target)
      if (!match) {
        continue
      }
      const fdInode = Number(match[1])
      if (neededInodes.has(fdInode)) {
        ownedInodes.add(fdInode)
        if (ownedInodes.size === neededInodes.size) {
          return true
        }
      }
    }
  }
  return ownedInodes.size === neededInodes.size
}
