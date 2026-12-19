// AOT cross-namespace socket probe: verify loopback timeout closure via /proc/net/tcp{,6}
// only under top-level WSL root-disk locality, staying fail-closed everywhere else.
import { EventEmitter } from 'node:events'
import * as nodeFs from 'node:fs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import type { Socket, createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../../src/shared/testing/remove-temp-dirs.test-support'
import {
  isLocalLoopbackHost,
  isWslTopLevelRootScoped,
  procNetHasNoLocalTcpListener,
  type WslRootScopeHooks
} from './orcad-internal-cross-ns-proc-net'
import { probeCrossNsSocket } from './orcad-internal-cross-ns-probe'

const TCP4_HEADER =
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n'
const TCP6_HEADER =
  '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n'
const TOP_LEVEL_STATUS = 'Name:\tnode\nPid:\t444\nNSpid:\t444\n'
const NESTED_NS_STATUS = 'Name:\tnode\nPid:\t444\nNSpid:\t444\t1\n'

function tcp4Row(slot: number, port: number, state: string, addrHex = '0100007F'): string {
  const hexPort = port.toString(16).toUpperCase().padStart(4, '0')
  return `   ${slot}: ${addrHex}:${hexPort} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 12345 1\n`
}

function tcp6Row(
  slot: number,
  port: number,
  state: string,
  addrHex = '00000000000000000000000001000000'
): string {
  const hexPort = port.toString(16).toUpperCase().padStart(4, '0')
  return `   ${slot}: ${addrHex}:${hexPort} 00000000000000000000000000000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 12345 1\n`
}

type FakeTcpBehavior =
  | 'stall-before-connect'
  | 'etimedout-before-connect'
  | 'hang-after-connect'
  | 'econnrefused'

type FakeWslEnv = {
  wslInterop?: boolean
  env?: NodeJS.ProcessEnv
  procSelfStatus?: string | null
  rootDev?: number
  dataDev?: number
  sourceDev?: number
}

function errnoError(message: string, code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code })
}

class FakeSocket extends EventEmitter {
  destroyed = false
  setTimeout(_ms: number): this {
    return this
  }
  write(_data: string | Uint8Array): boolean {
    return true
  }
  destroy(): this {
    this.destroyed = true
    return this
  }
}

function makeFakeConnect(options: {
  unixError?: string
  tcpBehavior: FakeTcpBehavior
}): typeof createConnection {
  const connect = (arg: unknown): Socket => {
    const socket = new FakeSocket()
    if (typeof arg === 'string') {
      queueMicrotask(() => {
        if (!socket.destroyed) {
          socket.emit('error', errnoError('unix error', options.unixError ?? 'ENOENT'))
        }
      })
    } else if (options.tcpBehavior === 'econnrefused') {
      queueMicrotask(() => {
        if (!socket.destroyed) {
          socket.emit('error', errnoError('refused', 'ECONNREFUSED'))
        }
      })
    } else if (options.tcpBehavior === 'etimedout-before-connect') {
      queueMicrotask(() => {
        if (!socket.destroyed) {
          socket.emit('error', errnoError('timed out', 'ETIMEDOUT'))
        }
      })
    } else if (options.tcpBehavior === 'hang-after-connect') {
      queueMicrotask(() => {
        if (!socket.destroyed) {
          socket.emit('connect')
        }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeSocket implements every method the probe uses.
    return socket as unknown as Socket
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam matching net.createConnection overloads used by the probe.
  return connect as unknown as typeof createConnection
}

function makeWslScopeHooks(
  dataDir: string,
  sourcePath: string | undefined,
  wsl: FakeWslEnv
): WslRootScopeHooks {
  const rootDev = wsl.rootDev ?? 2049
  const dataDev = wsl.dataDev ?? rootDev
  const sourceDev = wsl.sourceDev ?? dataDev
  return {
    env: wsl.env ?? { WSL_DISTRO_NAME: 'Ubuntu' },
    exists: (path: string) =>
      path === '/proc/sys/fs/binfmt_misc/WSLInterop'
        ? (wsl.wslInterop ?? true)
        : nodeFs.existsSync(path),
    readFile: (path: string) => {
      if (path === '/proc/self/status') {
        if (wsl.procSelfStatus === null) {
          throw errnoError('missing status', 'ENOENT')
        }
        return wsl.procSelfStatus ?? TOP_LEVEL_STATUS
      }
      return nodeFs.readFileSync(path, 'utf8')
    },
    statDev: (path: string) => {
      if (path === '/') {
        return rootDev
      }
      if (path === dataDir) {
        return dataDev
      }
      if (sourcePath && path === sourcePath) {
        return sourceDev
      }
      return rootDev
    }
  }
}

describe('AOT cross-namespace socket probe loopback closure fallback', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))

  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orcad-aot-cross-ns-'))
    dirs.push(dir)
    return dir
  }

  function makeProcNet(tcp4: string | null, tcp6: string | null): string {
    const dir = join(tempDir(), 'proc-net')
    mkdirSync(dir, { recursive: true })
    if (tcp4 !== null) {
      writeFileSync(join(dir, 'tcp'), tcp4)
    }
    if (tcp6 !== null) {
      writeFileSync(join(dir, 'tcp6'), tcp6)
    }
    return dir
  }

  function writeRuntimeMeta(
    dir: string,
    wsEndpoint: string,
    unixEndpoint?: string,
    extraTransports: { kind: string; endpoint: string }[] = []
  ): string {
    const metaPath = join(dir, 'orca-runtime.json')
    const transports = [
      ...(unixEndpoint ? [{ kind: 'unix', endpoint: unixEndpoint }] : []),
      { kind: 'websocket', endpoint: wsEndpoint },
      ...extraTransports
    ]
    writeFileSync(metaPath, JSON.stringify({ pid: 999999, runtimeId: 'rt-1', transports }))
    return metaPath
  }

  function probe(args: {
    metaPath: string
    lockPath: string
    readinessPath?: string
    procNetDir: string
    unixError?: string
    tcpBehavior: FakeTcpBehavior
    wsl?: FakeWslEnv
  }): Promise<string> {
    const sourcePath = nodeFs.existsSync(args.metaPath) ? args.metaPath : args.readinessPath
    return probeCrossNsSocket(args.metaPath, args.lockPath, args.readinessPath, {
      procNetDir: args.procNetDir,
      timeoutMs: 25,
      connect: makeFakeConnect({
        unixError: args.unixError,
        tcpBehavior: args.tcpBehavior
      }),
      wslScope: makeWslScopeHooks(dirname(args.metaPath), sourcePath, args.wsl ?? {})
    })
  }

  it('recognizes only literal loopback and unspecified local-bind IP hosts', () => {
    expect(isLocalLoopbackHost('127.0.0.1')).toBe(true)
    expect(isLocalLoopbackHost('127.0.1.1')).toBe(true)
    expect(isLocalLoopbackHost('::1')).toBe(true)
    expect(isLocalLoopbackHost('0.0.0.0')).toBe(true)
    expect(isLocalLoopbackHost('::')).toBe(true)
    expect(isLocalLoopbackHost('::ffff:7f00:1')).toBe(true)
    expect(isLocalLoopbackHost('192.168.1.5')).toBe(false)
    expect(isLocalLoopbackHost('100.64.1.20')).toBe(false)
    expect(isLocalLoopbackHost('fe80::1')).toBe(false)
    expect(isLocalLoopbackHost('localhost')).toBe(false)
  })

  it('returns REFUSED when orca-runtime.json exists and CLEAN for readiness-only fallback', async () => {
    const procNetDir = makeProcNet(
      `${TCP4_HEADER}${tcp4Row(0, 53, '0A')}${tcp4Row(1, 6800, '06')}`,
      TCP6_HEADER
    )
    const root = tempDir()
    const metaPath = writeRuntimeMeta(root, 'ws://127.0.0.1:6800', '/tmp/missing.sock')
    expect(
      await probe({
        metaPath,
        lockPath: join(root, 'orcad.lock'),
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('REFUSED')

    const lockedDir = tempDir()
    const lockedMeta = writeRuntimeMeta(lockedDir, 'ws://0.0.0.0:6800', '/tmp/missing.sock')
    const lockPath = join(lockedDir, 'orcad.lock')
    writeFileSync(lockPath, '{"pid":999999}')
    expect(
      await probe({
        metaPath: lockedMeta,
        lockPath,
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'etimedout-before-connect'
      })
    ).toBe('MISSING_SOCK')

    const readyDir = tempDir()
    const readinessPath = join(readyDir, '.orcad-readiness')
    writeFileSync(
      readinessPath,
      `${JSON.stringify({ type: 'orca_server_ready', boundEndpoint: 'ws://[::1]:6800' })}\n`
    )
    expect(
      await probe({
        metaPath: join(readyDir, 'orca-runtime.json'),
        lockPath: join(readyDir, 'orcad.lock'),
        readinessPath,
        procNetDir,
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('CLEAN')
  })

  it('allows absent /proc/net/tcp6 and rejects EISDIR on /proc/net/tcp6', async () => {
    const root = tempDir()
    const metaPath = writeRuntimeMeta(root, 'ws://127.0.0.1:6800', '/tmp/missing.sock')
    const procNetDir = makeProcNet(TCP4_HEADER, null)
    expect(
      await probe({
        metaPath,
        lockPath: join(root, 'orcad.lock'),
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('REFUSED')

    mkdirSync(join(procNetDir, 'tcp6'))
    expect(procNetHasNoLocalTcpListener(6800, procNetDir)).toBe(false)
  })

  it.each([
    ['an IPv4 listener', `${TCP4_HEADER}${tcp4Row(0, 6800, '0A')}`, TCP6_HEADER],
    ['an IPv6 listener', TCP4_HEADER, `${TCP6_HEADER}${tcp6Row(0, 6800, '0A')}`],
    ['missing /proc/net/tcp', null, TCP6_HEADER],
    ['malformed /proc/net/tcp header', 'bad header\n', TCP6_HEADER],
    ['truncated /proc/net/tcp row', `${TCP4_HEADER}   0: short\n`, TCP6_HEADER]
  ] as const)('stays UNKNOWN for %s', async (_label, tcp4, tcp6) => {
    const root = tempDir()
    const metaPath = writeRuntimeMeta(root, 'ws://127.0.0.1:6800', '/tmp/missing.sock')
    expect(
      await probe({
        metaPath,
        lockPath: join(root, 'orcad.lock'),
        procNetDir: makeProcNet(tcp4, tcp6),
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('UNKNOWN')
  })

  it('stays UNKNOWN off WSL, in nested namespaces, on shared disks, for remote/hung peers, or named-pipe metadata', async () => {
    const procNetDir = makeProcNet(TCP4_HEADER, TCP6_HEADER)
    const root = tempDir()
    const metaPath = writeRuntimeMeta(root, 'ws://127.0.0.1:6800', '/tmp/missing.sock')
    const lockPath = join(root, 'orcad.lock')

    for (const wsl of [
      { wslInterop: false, env: {} },
      { procSelfStatus: NESTED_NS_STATUS },
      { rootDev: 2049, dataDev: 4096 },
      { rootDev: 2049, dataDev: 2049, sourceDev: 4096 }
    ]) {
      expect(
        await probe({
          metaPath,
          lockPath,
          procNetDir,
          unixError: 'ENOENT',
          tcpBehavior: 'stall-before-connect',
          wsl
        })
      ).toBe('UNKNOWN')
    }

    expect(
      isWslTopLevelRootScoped(
        root,
        metaPath,
        makeWslScopeHooks(root, metaPath, { procSelfStatus: null })
      )
    ).toBe(false)

    expect(
      await probe({
        metaPath,
        lockPath,
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'hang-after-connect'
      })
    ).toBe('UNKNOWN')

    const remoteDir = tempDir()
    const remoteMeta = writeRuntimeMeta(remoteDir, 'ws://192.168.1.5:6800', '/tmp/missing.sock')
    expect(
      await probe({
        metaPath: remoteMeta,
        lockPath: join(remoteDir, 'orcad.lock'),
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('UNKNOWN')

    const winDir = tempDir()
    const winMeta = writeRuntimeMeta(winDir, 'ws://127.0.0.1:6800', undefined, [
      { kind: 'named-pipe', endpoint: '\\\\.\\pipe\\orca-runtime' }
    ])
    expect(
      await probe({
        metaPath: winMeta,
        lockPath: join(winDir, 'orcad.lock'),
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('UNKNOWN')
  })
})
