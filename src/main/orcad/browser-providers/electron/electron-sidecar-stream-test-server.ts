import { createServer, type Server, type Socket } from 'node:net'
import { mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type FakeSidecarServer = {
  endpoint: string
  requests: Record<string, unknown>[]
}

export type FakeSidecarResponder = (request: Record<string, unknown>, socket: Socket) => void

// One NDJSON request per line; the responder script decides what each request answers.
export async function startFakeSidecarServer(
  endpoint: string,
  respond: FakeSidecarResponder
): Promise<FakeSidecarServer> {
  const requests: Record<string, unknown>[] = []
  const server: Server = createServer((socket) => {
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
  await new Promise<void>((resolve) => server.listen(endpoint, resolve))
  return { endpoint, requests }
}

export function requestId(request: Record<string, unknown>): string {
  const id = request.id
  if (typeof id !== 'string') {
    throw new Error('fake sidecar request is missing its id')
  }
  return id
}

export function makeTempSocketDir(prefix: string): string {
  const dir = join(
    tmpdir(),
    `${prefix}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  )
  mkdirSync(dir, { mode: 0o700, recursive: true })
  return dir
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
