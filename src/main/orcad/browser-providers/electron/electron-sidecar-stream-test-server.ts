import { createServer, type Server, type Socket } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export type FakeSidecarServer = {
  endpoint: string
  requests: Record<string, unknown>[]
  /** Destroys accepted sockets, closes the server, then removes the socket's temp directory. */
  dispose: () => Promise<void>
}

export type FakeSidecarResponder = (request: Record<string, unknown>, socket: Socket) => void

// One NDJSON request per line; the responder script decides what each request answers.
export async function startFakeSidecarServer(
  endpoint: string,
  respond: FakeSidecarResponder
): Promise<FakeSidecarServer> {
  const requests: Record<string, unknown>[] = []
  const acceptedSockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    acceptedSockets.add(socket)
    socket.on('close', () => acceptedSockets.delete(socket))
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('data', (chunk: string) => {
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const raw = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (raw) {
          const request: Record<string, unknown> = JSON.parse(raw)
          requests.push(request)
          respond(request, socket)
        }
        newline = buffer.indexOf('\n')
      }
    })
  })
  // A bind failure (bad path, EADDRINUSE) must reject, not crash as an unhandled 'error' event.
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error)
    server.once('error', onError)
    server.listen(endpoint, () => {
      server.off('error', onError)
      resolve()
    })
  })
  const dispose = async (): Promise<void> => {
    for (const socket of acceptedSockets) {
      socket.destroy()
    }
    acceptedSockets.clear()
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
    })
    removeDir(dirname(endpoint))
  }
  return { endpoint, requests, dispose }
}

export function requestId(request: Record<string, unknown>): string {
  const id = request.id
  if (typeof id !== 'string') {
    throw new Error('fake sidecar request is missing its id')
  }
  return id
}

export function makeTempSocketDir(prefix: string): string {
  // mkdtemp appends six random chars; keep the prefix short so the full socket path stays well
  // under macOS's 103-byte sun_path limit even when TMPDIR is long.
  return mkdtempSync(join(tmpdir(), prefix))
}

export function removeDir(dir: string): void {
  rmSync(dir, { force: true, recursive: true })
}

export async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('timed out waiting for condition')
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
