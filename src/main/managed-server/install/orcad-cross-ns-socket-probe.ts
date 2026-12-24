import { existsSync, readFileSync, statSync } from 'node:fs'
import { createConnection } from 'node:net'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import {
  hasNoLinuxLoopbackTcpListener,
  type LinuxLoopbackTcpListenerDeps
} from './orcad-loopback-tcp-listener'
import { ORCAD_READINESS_MAX_BYTES } from './orcad-remote-host-support'
import { ORCAD_RUNTIME_METADATA_MAX_BYTES } from './orcad-runtime-metadata-parse'

const HELLO_PAYLOAD = Buffer.from(
  '{"type":"e2ee_hello","v":2,"clientPublicKeyB64":"CQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","clientNonceB64":"AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=","capabilities":{"framing":[2],"payloadKinds":["text","binary"]},"context":{"protocol":"orca-mobile-e2ee","initiator":"mobile","responder":"desktop","transport":"direct"}}'
)
const HELLO_FRAME = Buffer.concat([
  Buffer.from([0x81, 0xfe, HELLO_PAYLOAD.length >> 8, HELLO_PAYLOAD.length & 255, 0, 0, 0, 0]),
  HELLO_PAYLOAD
])

export type CrossNsSocketProbeTestOptions = {
  timeoutMs?: number
  loopbackDeps?: LinuxLoopbackTcpListenerDeps
  createTcpConnection?: (options: {
    host: string
    port: number
  }) => ReturnType<typeof createConnection>
  onResult?: (result: string) => void
}

/** Mirrors `CROSS_NS_NODE_SOCKET_PROBE` for AOT `orcad` binaries without `BUN_BE_BUN=1`. */
export function runOrcadInternalCrossNsSocketProbe(
  metaPath: string | undefined,
  lockPath: string | undefined,
  readinessPath?: string,
  options?: CrossNsSocketProbeTestOptions
): void {
  let settled = false
  const done = (result: string): void => {
    if (settled) {
      return
    }
    settled = true
    if (options?.onResult) {
      options.onResult(result)
      return
    }
    process.stdout.write(`${result}\n`, () => process.exit(0))
  }
  if (!metaPath || !lockPath) {
    done('UNKNOWN')
    return
  }
  let unixEndpoint = ''
  let wsEndpoint = ''
  try {
    if (statSync(metaPath).size <= ORCAD_RUNTIME_METADATA_MAX_BYTES) {
      const parsed: {
        transports?: { kind?: unknown; endpoint?: unknown }[]
        transport?: { kind?: unknown; endpoint?: unknown }
      } = JSON.parse(readFileSync(metaPath, 'utf8'))
      const transports = Array.isArray(parsed.transports)
        ? parsed.transports
        : parsed.transport
          ? [parsed.transport]
          : []
      const unix = transports.find((t) => t && t.kind === 'unix' && typeof t.endpoint === 'string')
      const ws = transports.find(
        (t) => t && t.kind === 'websocket' && typeof t.endpoint === 'string'
      )
      unixEndpoint = typeof unix?.endpoint === 'string' ? unix.endpoint : ''
      wsEndpoint = typeof ws?.endpoint === 'string' ? ws.endpoint : ''
    }
  } catch {
    // Missing or malformed metadata is classified below.
  }
  let expectedPubKey = ''
  try {
    const keypairPath = join(dirname(metaPath), E2EE_KEYPAIR_FILENAME)
    if (statSync(keypairPath).size <= ORCAD_RUNTIME_METADATA_MAX_BYTES) {
      const keypair: { publicKeyB64?: unknown } = JSON.parse(readFileSync(keypairPath, 'utf8'))
      if (typeof keypair.publicKeyB64 === 'string') {
        expectedPubKey = keypair.publicKeyB64
      }
    }
  } catch {
    // Missing keypair still permits matching e2ee_ready without key pinning.
  }
  if (!unixEndpoint && !wsEndpoint && !existsSync(lockPath) && readinessPath) {
    try {
      const size = statSync(readinessPath).size
      if (size > 0 && size <= ORCAD_READINESS_MAX_BYTES) {
        for (const line of readFileSync(readinessPath, 'utf8').split(/\r?\n/u)) {
          if (line.includes('orca_server_ready')) {
            const ready: { boundEndpoint?: unknown } = JSON.parse(line)
            if (typeof ready.boundEndpoint === 'string') {
              wsEndpoint = ready.boundEndpoint
              break
            }
          }
        }
      }
    } catch {
      // Unreadable readiness file falls through to CLEAN.
    }
  }
  const probeTcp = (refusedResult: string): boolean => {
    try {
      const url = new URL(wsEndpoint)
      if (url.protocol !== 'ws:') {
        return false
      }
      const host = url.hostname.replace(/^\[|\]$/g, '')
      const port = Number(url.port || 80)
      const timeoutMs = options?.timeoutMs ?? 1000
      const socket = (options?.createTcpConnection ?? createConnection)({ host, port })
      let buf = Buffer.alloc(0)
      let sentHello = false
      let connected = false
      const finish = (value: string): void => {
        clearTimeout(deadline)
        socket.destroy()
        done(value)
      }
      const refusedVerdict = (): string =>
        refusedResult === 'CLEAN' && existsSync(lockPath) ? 'MISSING_SOCK' : refusedResult
      const onTimeout = (): void => {
        finish(
          !connected && hasNoLinuxLoopbackTcpListener(host, port, options?.loopbackDeps)
            ? refusedVerdict()
            : 'UNKNOWN'
        )
      }
      const deadline = setTimeout(onTimeout, timeoutMs)
      socket.setTimeout(timeoutMs)
      socket.on('connect', () => {
        connected = true
        socket.write(
          `GET / HTTP/1.1\r\nHost: ${url.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\nSec-WebSocket-Version: 13\r\n\r\n`
        )
      })
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk])
        if (buf.length > 8192) {
          finish('UNKNOWN')
          return
        }
        if (buf.length >= 5 && !buf.subarray(0, 5).toString('latin1').startsWith('HTTP/')) {
          finish(refusedVerdict())
          return
        }
        const headerEnd = buf.indexOf('\r\n\r\n')
        if (headerEnd === -1) {
          return
        }
        const statusLine = buf.subarray(0, headerEnd).toString('latin1')
        if (!/^HTTP\/1\.1 101\b/i.test(statusLine)) {
          // Live orcad WebSocketServer upgrades valid GET / requests to 101 (or drops at TCP accept); 2xx/3xx/401/403/404/405 prove another HTTP service.
          finish(
            /^HTTP\/1\.[01] (?:[23]\d\d|40[1345])\b/i.test(statusLine)
              ? refusedVerdict()
              : 'UNKNOWN'
          )
          return
        }
        if (!sentHello) {
          sentHello = true
          socket.write(HELLO_FRAME)
        }
        const frame = buf.subarray(headerEnd + 4)
        if (frame.length < 2) {
          return
        }
        let len = frame[1]! & 127
        let offset = 2
        if (len === 126) {
          if (frame.length < 4) {
            return
          }
          len = (frame[2]! << 8) | frame[3]!
          offset = 4
        } else if (len === 127) {
          finish('UNKNOWN')
          return
        }
        if (frame.length < offset + len) {
          return
        }
        const text = frame.subarray(offset, offset + len).toString('utf8')
        if ((frame[0]! & 15) === 8) {
          finish(text.includes('Invalid e2ee_hello') ? 'BUSY' : 'UNKNOWN')
          return
        }
        try {
          const reply: { type?: unknown; desktopPublicKeyB64?: unknown } = JSON.parse(text)
          if (reply?.type === 'e2ee_ready') {
            if (!expectedPubKey || reply.desktopPublicKeyB64 === expectedPubKey) {
              finish('BUSY')
            } else if (typeof reply.desktopPublicKeyB64 === 'string') {
              finish(refusedVerdict())
            } else {
              finish('UNKNOWN')
            }
            return
          }
          finish('UNKNOWN')
        } catch {
          finish('UNKNOWN')
        }
      })
      socket.on('end', () => finish('UNKNOWN'))
      socket.on('close', () => finish('UNKNOWN'))
      socket.on('timeout', onTimeout)
      socket.on('error', (error: NodeJS.ErrnoException) => {
        if (error?.code === 'ECONNREFUSED') {
          finish(refusedVerdict())
          return
        }
        finish(
          error?.code === 'ETIMEDOUT' &&
            !connected &&
            hasNoLinuxLoopbackTcpListener(host, port, options?.loopbackDeps)
            ? refusedVerdict()
            : 'UNKNOWN'
        )
      })
      return true
    } catch {
      return false
    }
  }
  if (!unixEndpoint) {
    if (wsEndpoint && probeTcp(existsSync(lockPath) ? 'MISSING_SOCK' : 'CLEAN')) {
      return
    }
    done(existsSync(lockPath) || existsSync(metaPath) ? 'BAD_META' : 'CLEAN')
    return
  }
  const socket = createConnection(unixEndpoint)
  socket.setTimeout(1000)
  socket.on('connect', () => {
    socket.destroy()
    done('BUSY')
  })
  socket.on('timeout', () => {
    socket.destroy()
    done('UNKNOWN')
  })
  socket.on('error', (error: NodeJS.ErrnoException) => {
    if (error?.code === 'ECONNREFUSED') {
      if (wsEndpoint && probeTcp('REFUSED')) {
        return
      }
      done('REFUSED')
      return
    }
    if (error?.code === 'ENOENT') {
      const missingResult = existsSync(lockPath) ? 'MISSING_SOCK' : 'CLEAN'
      if (wsEndpoint && probeTcp(missingResult)) {
        return
      }
      done(missingResult)
      return
    }
    done('UNKNOWN')
  })
}
