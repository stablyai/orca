import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { CROSS_NS_NODE_SOCKET_PROBE } from './orcad-cross-ns-probe'
import { runOrcadInternalCrossNsSocketProbe } from './orcad-cross-ns-socket-probe'
import {
  hasNoLinuxLoopbackTcpListener,
  type LinuxLoopbackTcpListenerDeps
} from './orcad-loopback-tcp-listener'

const PROC_TCP_HEADER =
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'

function procNetDeps(
  tcp: string | Error,
  tcp6: string | Error = `${PROC_TCP_HEADER}\n`,
  platform: NodeJS.Platform = 'linux'
): LinuxLoopbackTcpListenerDeps {
  return {
    platform,
    readFile: (path) => {
      const entry = path === '/proc/net/tcp' ? tcp : tcp6
      if (entry instanceof Error) {
        throw entry
      }
      return entry
    }
  }
}

function errno(code: string): NodeJS.ErrnoException {
  const err = new Error(code) as NodeJS.ErrnoException
  err.code = code
  return err
}

/** Fake TCP socket that never connects and emits no ECONNREFUSED, simulating WSL mirrored-mode hang. */
class HangingTcpSocket extends EventEmitter {
  destroyed = false
  setTimeout(_ms: number): this {
    return this
  }
  write(_chunk: string | Buffer): boolean {
    return true
  }
  destroy(): this {
    this.destroyed = true
    return this
  }
}

function runProbe(args: {
  metaPath: string
  lockPath: string
  readinessPath?: string
  socket: HangingTcpSocket
  loopbackDeps: LinuxLoopbackTcpListenerDeps
}): Promise<string> {
  return new Promise((resolve) => {
    runOrcadInternalCrossNsSocketProbe(args.metaPath, args.lockPath, args.readinessPath, {
      timeoutMs: 25,
      loopbackDeps: args.loopbackDeps,
      createTcpConnection: () => args.socket as unknown as Socket,
      onResult: resolve
    })
  })
}

describe('hasNoLinuxLoopbackTcpListener', () => {
  it('returns true on Linux when neither tcp nor tcp6 has a LISTEN socket on the port', () => {
    // 6800 = 0x1A90; include an outbound SYN_SENT (02), TIME_WAIT (06), and LISTEN (0A) on another port (6801 = 0x1A91).
    const tcp = [
      PROC_TCP_HEADER,
      '   0: 0100007F:1A91 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 100 1',
      '   1: 0100007F:C350 0100007F:1A90 02 00000000:00000000 00:00000000 00000000  1000 0 101 1',
      '   2: 0100007F:1A90 0100007F:C351 06 00000000:00000000 00:00000000 00000000  1000 0 102 1'
    ].join('\n')
    expect(hasNoLinuxLoopbackTcpListener('127.0.0.1', 6800, procNetDeps(tcp))).toBe(true)
    expect(hasNoLinuxLoopbackTcpListener('localhost', 6800, procNetDeps(tcp))).toBe(true)
    expect(hasNoLinuxLoopbackTcpListener('::1', 6800, procNetDeps(tcp))).toBe(true)
    expect(hasNoLinuxLoopbackTcpListener('127.0.0.2', 6800, procNetDeps(tcp))).toBe(true)
    expect(hasNoLinuxLoopbackTcpListener('0.0.0.0', 6800, procNetDeps(tcp))).toBe(true)
    expect(hasNoLinuxLoopbackTcpListener('::', 6800, procNetDeps(tcp))).toBe(true)
  })

  it('returns false when /proc/net/tcp has a LISTEN socket on the target port', () => {
    const tcp = [
      PROC_TCP_HEADER,
      '   0: 0100007F:1a90 00000000:0000 0a 00000000:00000000 00:00000000 00000000  1000 0 100 1'
    ].join('\n')
    expect(hasNoLinuxLoopbackTcpListener('127.0.0.1', 6800, procNetDeps(tcp))).toBe(false)
  })

  it('returns false when /proc/net/tcp6 has a dual-stack or IPv6 LISTEN socket on the target port', () => {
    const tcp6 = [
      PROC_TCP_HEADER,
      '   0: 00000000000000000000000000000000:1A90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 200 1'
    ].join('\n')
    expect(
      hasNoLinuxLoopbackTcpListener('127.0.0.1', 6800, procNetDeps(`${PROC_TCP_HEADER}\n`, tcp6))
    ).toBe(false)
  })

  it('allows absent /proc/net/tcp6 (ENOENT when IPv6 is disabled) but fails closed on other errors', () => {
    expect(
      hasNoLinuxLoopbackTcpListener(
        '127.0.0.1',
        6800,
        procNetDeps(`${PROC_TCP_HEADER}\n`, errno('ENOENT'))
      )
    ).toBe(true)
    expect(
      hasNoLinuxLoopbackTcpListener(
        '127.0.0.1',
        6800,
        procNetDeps(`${PROC_TCP_HEADER}\n`, errno('EACCES'))
      )
    ).toBe(false)
    expect(hasNoLinuxLoopbackTcpListener('127.0.0.1', 6800, procNetDeps(errno('ENOENT')))).toBe(
      false
    )
  })

  it('fails closed on non-Linux, non-loopback hosts, invalid ports, and malformed tables', () => {
    const clean = procNetDeps(`${PROC_TCP_HEADER}\n`)
    expect(
      hasNoLinuxLoopbackTcpListener(
        '127.0.0.1',
        6800,
        procNetDeps(`${PROC_TCP_HEADER}\n`, `${PROC_TCP_HEADER}\n`, 'darwin')
      )
    ).toBe(false)
    expect(
      hasNoLinuxLoopbackTcpListener(
        '127.0.0.1',
        6800,
        procNetDeps(`${PROC_TCP_HEADER}\n`, `${PROC_TCP_HEADER}\n`, 'win32')
      )
    ).toBe(false)
    expect(hasNoLinuxLoopbackTcpListener('10.0.0.5', 6800, clean)).toBe(false)
    expect(hasNoLinuxLoopbackTcpListener('example.com', 6800, clean)).toBe(false)
    expect(hasNoLinuxLoopbackTcpListener('127.0.0.1', 0, clean)).toBe(false)
    expect(hasNoLinuxLoopbackTcpListener('127.0.0.1', 65_536, clean)).toBe(false)
    expect(hasNoLinuxLoopbackTcpListener('127.0.0.1', Number.NaN, clean)).toBe(false)
    expect(hasNoLinuxLoopbackTcpListener('127.0.0.1', 6800, procNetDeps(''))).toBe(false)
    expect(hasNoLinuxLoopbackTcpListener('127.0.0.1', 6800, procNetDeps('corrupt header\n'))).toBe(
      false
    )
  })
})

describe('runOrcadInternalCrossNsSocketProbe loopback timeout fallback', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))
  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orcad-cross-ns-probe-'))
    dirs.push(dir)
    return dir
  }

  it('recovers as CLEAN when stale orca-runtime.json has missing unix socket and hanging loopback TCP with no listener', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    writeFileSync(
      metaPath,
      JSON.stringify({
        pid: 424242,
        transports: [
          { kind: 'unix', endpoint: join(dir, 'missing.sock') },
          { kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }
        ]
      })
    )
    const socket = new HangingTcpSocket()
    const result = await runProbe({
      metaPath,
      lockPath,
      socket,
      loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`)
    })
    expect(result).toBe('CLEAN')
    expect(socket.destroyed).toBe(true)
  })

  it('returns MISSING_SOCK (not CLEAN) when orcad.lock still exists alongside hanging loopback TCP', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    writeFileSync(
      metaPath,
      JSON.stringify({
        pid: 424242,
        transports: [
          { kind: 'unix', endpoint: join(dir, 'missing.sock') },
          { kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }
        ]
      })
    )
    writeFileSync(lockPath, JSON.stringify({ pid: 424242 }))
    const result = await runProbe({
      metaPath,
      lockPath,
      socket: new HangingTcpSocket(),
      loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`)
    })
    expect(result).toBe('MISSING_SOCK')
  })

  it('rechecks orcad.lock and returns MISSING_SOCK when the lock appears while loopback TCP is pending', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    writeFileSync(
      metaPath,
      JSON.stringify({
        pid: 424242,
        transports: [{ kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }]
      })
    )
    const pendingTimeout = runProbe({
      metaPath,
      lockPath,
      socket: new HangingTcpSocket(),
      loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`)
    })
    writeFileSync(lockPath, JSON.stringify({ pid: 424243 }))
    expect(await pendingTimeout).toBe('MISSING_SOCK')

    const dir2 = tempDir()
    const metaPath2 = join(dir2, 'orca-runtime.json')
    const lockPath2 = join(dir2, 'orcad.lock')
    writeFileSync(
      metaPath2,
      JSON.stringify({
        pid: 424242,
        transports: [{ kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }]
      })
    )
    const socket2 = new HangingTcpSocket()
    const pendingEtimedout = runProbe({
      metaPath: metaPath2,
      lockPath: lockPath2,
      socket: socket2,
      loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`)
    })
    writeFileSync(lockPath2, JSON.stringify({ pid: 424244 }))
    socket2.emit('error', errno('ETIMEDOUT'))
    expect(await pendingEtimedout).toBe('MISSING_SOCK')

    const dir3 = tempDir()
    const metaPath3 = join(dir3, 'orca-runtime.json')
    const lockPath3 = join(dir3, 'orcad.lock')
    writeFileSync(
      metaPath3,
      JSON.stringify({
        pid: 424242,
        transports: [{ kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }]
      })
    )
    const socket3 = new HangingTcpSocket()
    const pendingRefused = runProbe({
      metaPath: metaPath3,
      lockPath: lockPath3,
      socket: socket3,
      loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`)
    })
    writeFileSync(lockPath3, JSON.stringify({ pid: 424245 }))
    socket3.emit('error', errno('ECONNREFUSED'))
    expect(await pendingRefused).toBe('MISSING_SOCK')
  })

  it('recovers as CLEAN when ETIMEDOUT fires before connect and no listener exists', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    writeFileSync(
      metaPath,
      JSON.stringify({
        pid: 424242,
        transports: [{ kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }]
      })
    )
    const socket = new HangingTcpSocket()
    queueMicrotask(() => socket.emit('error', errno('ETIMEDOUT')))
    const result = await runProbe({
      metaPath,
      lockPath,
      socket,
      loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`)
    })
    expect(result).toBe('CLEAN')
  })

  it('recovers as CLEAN when stale .orcad-readiness names a closed loopback boundEndpoint that hangs', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    const readinessPath = join(dir, '.orcad-readiness')
    writeFileSync(
      readinessPath,
      `${JSON.stringify({ event: 'orca_server_ready', boundEndpoint: 'ws://127.0.0.1:6800' })}\n`
    )
    const result = await runProbe({
      metaPath,
      lockPath,
      readinessPath,
      socket: new HangingTcpSocket(),
      loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`)
    })
    expect(result).toBe('CLEAN')
  })

  it('stays UNKNOWN (blocks launch) when /proc/net/tcp shows a live LISTEN socket on that port', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    writeFileSync(
      metaPath,
      JSON.stringify({
        pid: 424242,
        transports: [{ kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }]
      })
    )
    const liveTcp = [
      PROC_TCP_HEADER,
      '   0: 0100007F:1A90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000 0 100 1'
    ].join('\n')
    const result = await runProbe({
      metaPath,
      lockPath,
      socket: new HangingTcpSocket(),
      loopbackDeps: procNetDeps(liveTcp)
    })
    expect(result).toBe('UNKNOWN')
  })

  it('stays UNKNOWN when TCP connects and then times out waiting for a WebSocket reply', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    writeFileSync(
      metaPath,
      JSON.stringify({
        pid: 424242,
        transports: [{ kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }]
      })
    )
    const socket = new HangingTcpSocket()
    queueMicrotask(() => socket.emit('connect'))
    const result = await runProbe({
      metaPath,
      lockPath,
      socket,
      loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`)
    })
    expect(result).toBe('UNKNOWN')
  })

  it('fails closed as UNKNOWN when /proc/net/tcp is unreadable or on non-Linux', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    writeFileSync(
      metaPath,
      JSON.stringify({
        pid: 424242,
        transports: [{ kind: 'websocket', endpoint: 'ws://127.0.0.1:6800' }]
      })
    )
    expect(
      await runProbe({
        metaPath,
        lockPath,
        socket: new HangingTcpSocket(),
        loopbackDeps: procNetDeps(errno('EACCES'))
      })
    ).toBe('UNKNOWN')
    expect(
      await runProbe({
        metaPath,
        lockPath,
        socket: new HangingTcpSocket(),
        loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`, `${PROC_TCP_HEADER}\n`, 'darwin')
      })
    ).toBe('UNKNOWN')
  })

  it('reports BAD_META for corrupt orca-runtime.json without crashing', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    writeFileSync(metaPath, '{corrupt json')
    const result = await runProbe({
      metaPath,
      lockPath,
      socket: new HangingTcpSocket(),
      loopbackDeps: procNetDeps(`${PROC_TCP_HEADER}\n`)
    })
    expect(result).toBe('BAD_META')
  })
})

describe('CROSS_NS_NODE_SOCKET_PROBE inline script', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))
  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orcad-inline-probe-'))
    dirs.push(dir)
    return dir
  }

  it('executes cleanly in node and returns UNKNOWN when a live server accepts TCP and stalls', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    const server = createServer((_socket) => {
      // Hold connection open without replying to verify `!conn` prevents misclassifying a live server.
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      expect(address && typeof address === 'object').toBe(true)
      const port = (address as { port: number }).port
      writeFileSync(
        metaPath,
        JSON.stringify({
          pid: process.pid,
          transports: [{ kind: 'websocket', endpoint: `ws://127.0.0.1:${port}` }]
        })
      )
      const run = spawnSync(
        process.execPath,
        ['-e', CROSS_NS_NODE_SOCKET_PROBE, metaPath, lockPath, ''],
        { encoding: 'utf8', timeout: 5000 }
      )
      expect(run.status).toBe(0)
      expect(run.stderr).toBe('')
      expect(run.stdout.trim()).toBe('UNKNOWN')
    } finally {
      server.close()
    }
  })

  it('returns CLEAN on ECONNREFUSED for stale metadata with no lock', async () => {
    const dir = tempDir()
    const metaPath = join(dir, 'orca-runtime.json')
    const lockPath = join(dir, 'orcad.lock')
    // Reserve an ephemeral port, then close it so nothing is listening.
    const server = createServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    await new Promise<void>((resolve) => server.close(() => resolve()))
    writeFileSync(
      metaPath,
      JSON.stringify({
        pid: 424242,
        transports: [{ kind: 'websocket', endpoint: `ws://127.0.0.1:${port}` }]
      })
    )
    const run = spawnSync(
      process.execPath,
      ['-e', CROSS_NS_NODE_SOCKET_PROBE, metaPath, lockPath, ''],
      { encoding: 'utf8', timeout: 5000 }
    )
    expect(run.status).toBe(0)
    expect(run.stderr).toBe('')
    expect(run.stdout.trim()).toBe('CLEAN')
  })
})
