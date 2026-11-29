// Short-lived loopback TCP challenge-response proving a bare-env `orca mcp connect/exec`
// process's OS PID from kernel socket ownership while its TCP connection is open.
import { randomBytes } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { resolveLoopbackTcpClientPid } from './mcp-caller-tcp-peer-pid'

export {
  findLinuxLoopbackClientInode,
  parseDarwinLsofTcpClientPid
} from './mcp-caller-tcp-peer-pid'

const DEFAULT_TTL_MS = 15_000
const DEFAULT_MAX_PENDING = 64
const MAX_VERIFIED_TOKENS = 256
const SOCKET_TIMEOUT_MS = 3_000
const MAX_CHALLENGE_LINE_CHARS = 128

export type McpCallerAttestationService = {
  issueChallenge: () => Promise<{ port: number; challenge: string }>
  consumeAttestation: (token: string) => number | null
  dispose: () => void
}

export function createMcpCallerAttestationService(
  options: {
    resolvePeerPid?: (
      clientPort: number,
      serverPort: number,
      signal?: AbortSignal
    ) => Promise<number | null>
    ttlMs?: number
    maxPending?: number
  } = {}
): McpCallerAttestationService {
  const resolvePeerPid = options.resolvePeerPid ?? resolveLoopbackTcpClientPid
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  const maxPending = options.maxPending ?? DEFAULT_MAX_PENDING

  let server: Server | null = null
  let boundPort: number | null = null
  let listenPromise: Promise<number> | null = null
  let disposed = false

  const pending = new Map<string, number>()
  const verified = new Map<string, { pid: number; expiresAt: number }>()
  const activeLookups = new Set<AbortController>()

  const pruneExpired = (now: number) => {
    for (const [challenge, expiresAt] of pending) {
      if (expiresAt <= now) {
        pending.delete(challenge)
      }
    }
    for (const [token, entry] of verified) {
      if (entry.expiresAt <= now) {
        verified.delete(token)
      }
    }
  }

  const handleConnection = (socket: Socket) => {
    const remote = socket.remoteAddress
    const clientPort = socket.remotePort
    const serverPort = boundPort
    if (
      disposed ||
      (remote !== '127.0.0.1' && remote !== '::ffff:127.0.0.1') ||
      typeof clientPort !== 'number' ||
      clientPort <= 0 ||
      serverPort === null
    ) {
      socket.destroy()
      return
    }
    socket.setEncoding('utf8')
    socket.setTimeout(SOCKET_TIMEOUT_MS, () => socket.destroy())
    socket.on('error', () => {
      socket.destroy()
    })

    let buffered = ''
    let handled = false
    socket.on('data', (chunk: string) => {
      if (handled) {
        socket.destroy()
        return
      }
      buffered += chunk
      if (buffered.length > MAX_CHALLENGE_LINE_CHARS) {
        socket.destroy()
        return
      }
      const newlineIndex = buffered.indexOf('\n')
      if (newlineIndex === -1) {
        return
      }
      handled = true

      const challenge = buffered.slice(0, newlineIndex).trim()
      const now = Date.now()
      pruneExpired(now)
      const expiresAt = pending.get(challenge)
      pending.delete(challenge)
      if (!challenge || expiresAt === undefined || expiresAt <= now) {
        socket.destroy()
        return
      }

      const lookupAbort = new AbortController()
      activeLookups.add(lookupAbort)
      const abortLookup = () => lookupAbort.abort()
      const onEnd = () => {
        abortLookup()
        socket.destroy()
      }
      socket.once('close', abortLookup)
      socket.once('end', onEnd)
      if (disposed || socket.destroyed) {
        abortLookup()
      }

      // Resolve client socket ownership BEFORE replying/closing so the TCP tuple stays ESTABLISHED.
      void resolvePeerPid(clientPort, serverPort, lookupAbort.signal)
        .then((pid) => {
          if (
            disposed ||
            socket.destroyed ||
            lookupAbort.signal.aborted ||
            pid === null ||
            !Number.isSafeInteger(pid) ||
            pid <= 1
          ) {
            socket.destroy()
            return
          }
          const issuedAt = Date.now()
          pruneExpired(issuedAt)
          if (verified.size >= MAX_VERIFIED_TOKENS) {
            const oldest = verified.keys().next().value
            if (oldest !== undefined) {
              verified.delete(oldest)
            }
          }
          const token = randomBytes(24).toString('base64url')
          verified.set(token, { pid, expiresAt: issuedAt + ttlMs })
          socket.end(`${token}\n`)
        })
        .catch(() => {
          socket.destroy()
        })
        .finally(() => {
          activeLookups.delete(lookupAbort)
          socket.off('close', abortLookup)
          socket.off('end', onEnd)
        })
    })
  }

  const ensureListening = (): Promise<number> => {
    if (disposed) {
      return Promise.reject(new Error('attestation_service_disposed'))
    }
    if (boundPort !== null && server?.listening) {
      return Promise.resolve(boundPort)
    }
    if (listenPromise) {
      return listenPromise
    }
    const created = createServer(handleConnection)
    server = created
    listenPromise = new Promise<number>((resolve, reject) => {
      const onError = (error: Error) => {
        if (server === created) {
          server = null
          boundPort = null
          listenPromise = null
        }
        created.close()
        reject(error)
      }
      created.once('error', onError)
      created.listen(0, '127.0.0.1', () => {
        created.off('error', onError)
        created.unref()
        const address = created.address()
        if (!address || typeof address === 'string' || disposed) {
          created.close()
          if (server === created) {
            server = null
            boundPort = null
            listenPromise = null
          }
          reject(new Error('attestation_listen_failed'))
          return
        }
        boundPort = address.port
        resolve(address.port)
      })
    })
    return listenPromise
  }

  return {
    issueChallenge: async () => {
      const port = await ensureListening()
      const now = Date.now()
      pruneExpired(now)
      if (pending.size >= maxPending) {
        const oldest = pending.keys().next().value
        if (oldest !== undefined) {
          pending.delete(oldest)
        }
      }
      const challenge = randomBytes(24).toString('base64url')
      pending.set(challenge, now + ttlMs)
      return { port, challenge }
    },
    consumeAttestation: (token: string) => {
      if (!token) {
        return null
      }
      const now = Date.now()
      pruneExpired(now)
      const entry = verified.get(token)
      verified.delete(token)
      return entry && entry.expiresAt > now ? entry.pid : null
    },
    dispose: () => {
      disposed = true
      for (const lookupAbort of activeLookups) {
        lookupAbort.abort()
      }
      activeLookups.clear()
      listenPromise = null
      boundPort = null
      pending.clear()
      verified.clear()
      server?.close()
      server = null
    }
  }
}
