import { randomUUID } from 'node:crypto'
import { readFile, readlink, unlink } from 'node:fs/promises'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseLinuxStartTicks } from '../agent-hooks/installation/locking/managed-hook-owner-identity'
import type { BackendDesktopOwner } from '../../shared/backend/backend-service-contract'

export const DESKTOP_OWNER_POLL_MS = 2_000

export type DesktopOwnerWatchHandle = {
  socketPath: string
  close(): void
}

/**
 * Linux runtime role: opens a SOCK_CLOEXEC Unix socket so main's death delivers immediate EOF
 * to the backend with zero polling timers, even if a grandchild inherited Chromium's IPC fd.
 */
export async function createDesktopOwnerWatchServer(): Promise<
  DesktopOwnerWatchHandle | undefined
> {
  if (process.platform !== 'linux') {
    return undefined
  }
  const socketPath = join(tmpdir(), `orca-owner-${randomUUID().slice(0, 12)}.sock`)
  const sockets = new Set<Socket>()
  let closed = false
  let server: Server
  try {
    server = createServer((socket) => {
      if (closed) {
        socket.destroy()
        return
      }
      socket.unref()
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
      // Once the single backend connects, unlink the rendezvous path immediately.
      void unlink(socketPath).catch(() => {})
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.off('error', reject)
        resolve()
      })
    })
    server.unref()
  } catch {
    void unlink(socketPath).catch(() => {})
    return undefined
  }
  return {
    socketPath,
    close(): void {
      if (closed) {
        return
      }
      closed = true
      for (const socket of sockets) {
        socket.destroy()
      }
      sockets.clear()
      try {
        server.close()
      } catch {}
      void unlink(socketPath).catch(() => {})
    }
  }
}

let ownIdentity: Promise<BackendDesktopOwner | undefined> | undefined

/** Main's identity, so a Linux backend can tell main's death from a reused pid. */
export function readDesktopOwnerIdentity(): Promise<BackendDesktopOwner | undefined> {
  ownIdentity ??=
    process.platform !== 'linux'
      ? Promise.resolve(undefined)
      : Promise.all([readFile('/proc/self/stat', 'utf8'), readlink('/proc/self/ns/pid')])
          .then(([stat, pidNamespace]) => {
            const startTicks = parseLinuxStartTicks(stat)
            return startTicks ? { pid: process.pid, startTicks, pidNamespace } : undefined
          })
          .catch(() => undefined)
  return ownIdentity
}

/**
 * Linux: if another process keeps main's end of this utility's IPC socket open, main's death goes
 * unseen, so the backend outlives it holding the service lock and the next launch can't start.
 */
export async function watchDesktopOwner(
  owner: BackendDesktopOwner | undefined,
  onGone: () => void
): Promise<void> {
  if (process.platform !== 'linux') {
    return
  }
  const ownNamespace = await readlink('/proc/self/ns/pid').catch(() => null)
  if (!owner || ownNamespace !== owner.pidNamespace) {
    // Main's pid means nothing here; a wrong guess would stop a healthy backend.
    console.warn(`[backend] Can't identify the desktop process; not watching it.`)
    return
  }
  // Awaited so a desktop that already died stops the backend before it takes the lock.
  if (await isGone(owner)) {
    onGone()
    return
  }
  if (owner.socketPath) {
    const connected = await watchDesktopOwnerSocket(owner.socketPath, onGone)
    if (connected) {
      return
    }
  }
  let checking = false
  const check = (): void => {
    if (checking) {
      return
    }
    checking = true
    void isGone(owner)
      .then((gone) => {
        if (gone) {
          clearInterval(timer)
          onGone()
        }
      })
      .finally(() => {
        checking = false
      })
  }
  // Node exposes no exit event for a process it didn't spawn; this stops once main is gone.
  const timer = setInterval(check, DESKTOP_OWNER_POLL_MS)
  timer.unref()
}

/** True only on proof main is gone; an unreadable stat on a live pid never stops the backend. */
async function isGone(owner: BackendDesktopOwner): Promise<boolean> {
  try {
    process.kill(owner.pid, 0)
  } catch (error) {
    // EPERM: another user's process may hold the pid now; its start ticks decide.
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
      return true
    }
  }
  const stat = await readFile(`/proc/${owner.pid}/stat`, 'utf8').catch(() => null)
  if (!stat) {
    return false
  }
  const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3)
  const startTicks = parseLinuxStartTicks(stat)
  return state === 'Z' || state === 'X' || (startTicks !== null && startTicks !== owner.startTicks)
}

function watchDesktopOwnerSocket(socketPath: string, onGone: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let triggered = false
    const triggerGone = (): void => {
      if (triggered) {
        return
      }
      triggered = true
      onGone()
    }
    const socket = createConnection(socketPath)
    socket.once('connect', () => {
      settled = true
      socket.unref()
      socket.once('end', triggerGone)
      socket.once('close', triggerGone)
      socket.once('error', triggerGone)
      resolve(true)
    })
    socket.once('error', () => {
      if (!settled) {
        settled = true
        socket.destroy()
        resolve(false)
      }
    })
  })
}
