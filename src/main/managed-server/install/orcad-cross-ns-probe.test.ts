// Inline cross-namespace socket probe + AOT UNKNOWN fallback: verify `CROSS_NS_NODE_SOCKET_PROBE`
// proves loopback closure via /proc/net/tcp{,6} ONLY on top-level WSL root-disk data roots,
// returning REFUSED when orca-runtime.json exists so the guard enforces local-FS checks.
import { EventEmitter } from 'node:events'
import * as nodeFs from 'node:fs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import * as nodePath from 'node:path'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  CROSS_NS_NODE_SOCKET_PROBE,
  posixCrossNamespaceDeadProbeCommand
} from './orcad-cross-ns-probe'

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
  write(_data: string | Buffer): boolean {
    return true
  }
  destroy(): this {
    this.destroyed = true
    return this
  }
}

function makeFakeConnect(options: { unixError?: string; tcpBehavior: FakeTcpBehavior }) {
  return (arg: unknown): FakeSocket => {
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
    return socket
  }
}

/** Runs the exact inline `CROSS_NS_NODE_SOCKET_PROBE` string with controlled net, WSL, and `/proc` fixtures. */
function runInlineProbe(args: {
  metaPath: string
  lockPath: string
  readinessPath?: string
  procNetDir: string
  unixError?: string
  tcpBehavior: FakeTcpBehavior
  wsl?: FakeWslEnv
}): Promise<string> {
  return new Promise((resolve) => {
    const wsl = args.wsl ?? {}
    const rootDev = wsl.rootDev ?? 2049
    const dataDev = wsl.dataDev ?? rootDev
    const sourceDev = wsl.sourceDev ?? dataDev
    const dataDir = nodePath.dirname(args.metaPath)
    const connect = makeFakeConnect({
      unixError: args.unixError,
      tcpBehavior: args.tcpBehavior
    })
    const fakeFs = {
      ...nodeFs,
      existsSync: (filePath: nodeFs.PathLike) => {
        if (filePath === '/proc/sys/fs/binfmt_misc/WSLInterop') {
          return wsl.wslInterop ?? true
        }
        return nodeFs.existsSync(filePath)
      },
      statSync: (filePath: nodeFs.PathLike) => {
        if (filePath === '/') {
          return { dev: rootDev, size: 0 }
        }
        const real = nodeFs.statSync(filePath)
        if (filePath === dataDir) {
          return { ...real, dev: dataDev }
        }
        if (filePath === args.metaPath || (args.readinessPath && filePath === args.readinessPath)) {
          return { ...real, dev: sourceDev }
        }
        return { ...real, dev: rootDev }
      },
      readFileSync: (filePath: nodeFs.PathOrFileDescriptor, encoding?: unknown) => {
        if (filePath === '/proc/self/status') {
          if (wsl.procSelfStatus === null) {
            throw errnoError('missing status', 'ENOENT')
          }
          return wsl.procSelfStatus ?? TOP_LEVEL_STATUS
        }
        if (filePath === '/proc/net/tcp') {
          return nodeFs.readFileSync(join(args.procNetDir, 'tcp'), 'utf8')
        }
        if (filePath === '/proc/net/tcp6') {
          return nodeFs.readFileSync(join(args.procNetDir, 'tcp6'), 'utf8')
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards remaining fs reads untouched.
        return nodeFs.readFileSync(filePath, encoding as BufferEncoding)
      }
    }
    const fakeRequire = (specifier: string): unknown => {
      if (specifier === 'node:fs') {
        return fakeFs
      }
      if (specifier === 'node:net') {
        return { createConnection: connect }
      }
      if (specifier === 'node:path') {
        return nodePath
      }
      throw new Error(`unexpected require(${specifier})`)
    }
    let output = ''
    let resolved = false
    const finish = (): void => {
      if (!resolved) {
        resolved = true
        resolve(output.trim())
      }
    }
    const fakeConsole = {
      log: (value: unknown) => {
        output += `${String(value)}\n`
      }
    }
    const fakeProcess = {
      argv: ['node', '-e', args.metaPath, args.lockPath, args.readinessPath ?? ''],
      env: wsl.env ?? { WSL_DISTRO_NAME: 'Ubuntu' },
      exit: () => {
        finish()
      }
    }
    // Cap the inline probe's 1000ms timer to 25ms so the test runs deterministically without sleeping.
    const fastSetTimeout = (fn: () => void, ms?: number): ReturnType<typeof setTimeout> =>
      setTimeout(fn, Math.min(ms ?? 0, 25))
    const runner = new Function(
      'require',
      'process',
      'console',
      'Buffer',
      'URL',
      'setTimeout',
      'clearTimeout',
      CROSS_NS_NODE_SOCKET_PROBE
    )
    runner(fakeRequire, fakeProcess, fakeConsole, Buffer, URL, fastSetTimeout, clearTimeout)
  })
}

describe('inline cross-namespace socket probe loopback closure fallback', () => {
  const dirs: string[] = []
  afterEach(async () => await removeTempDirs(dirs.splice(0)))

  const tempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orcad-cross-ns-'))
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

  it('returns REFUSED (not CLEAN) on a stalled WSL-mirrored loopback probe when orca-runtime.json exists', async () => {
    const root = tempDir()
    const metaPath = writeRuntimeMeta(root, 'ws://127.0.0.1:6800', '/tmp/missing-orca.sock')
    const lockPath = join(root, 'orcad.lock')
    const procNetDir = makeProcNet(
      `${TCP4_HEADER}${tcp4Row(0, 53, '0A')}${tcp4Row(1, 6800, '06')}`,
      TCP6_HEADER
    )

    // Returning REFUSED (rather than CLEAN) keeps the unmarked guard's local-FS check active.
    expect(
      await runInlineProbe({
        metaPath,
        lockPath,
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('REFUSED')
  })

  it('preserves REFUSED, MISSING_SOCK, and readiness-fallback verdicts across loopback variants', async () => {
    const procNetDir = makeProcNet(TCP4_HEADER, TCP6_HEADER)

    const refusedDir = tempDir()
    const refusedMeta = writeRuntimeMeta(refusedDir, 'ws://[::1]:6800', '/tmp/stale.sock')
    expect(
      await runInlineProbe({
        metaPath: refusedMeta,
        lockPath: join(refusedDir, 'orcad.lock'),
        procNetDir,
        unixError: 'ECONNREFUSED',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('REFUSED')

    const lockedDir = tempDir()
    const lockedMeta = writeRuntimeMeta(lockedDir, 'ws://0.0.0.0:6800', '/tmp/missing.sock')
    const lockPath = join(lockedDir, 'orcad.lock')
    writeFileSync(lockPath, '{"pid":999999}')
    expect(
      await runInlineProbe({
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
      `${JSON.stringify({ type: 'orca_server_ready', boundEndpoint: 'ws://127.0.0.1:6800' })}\n`
    )
    expect(
      await runInlineProbe({
        metaPath: join(readyDir, 'orca-runtime.json'),
        lockPath: join(readyDir, 'orcad.lock'),
        readinessPath,
        procNetDir,
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('CLEAN')
  })

  it('allows absent /proc/net/tcp6 when IPv6 is disabled in the kernel', async () => {
    const root = tempDir()
    const metaPath = writeRuntimeMeta(root, 'ws://127.0.0.1:6800', '/tmp/missing.sock')
    const procNetDir = makeProcNet(TCP4_HEADER, null)

    expect(
      await runInlineProbe({
        metaPath,
        lockPath: join(root, 'orcad.lock'),
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('REFUSED')
  })

  it.each([
    [
      'an IPv4 TCP_LISTEN entry on the same port',
      `${TCP4_HEADER}${tcp4Row(0, 6800, '0A')}`,
      TCP6_HEADER
    ],
    [
      'an IPv6 dual-stack TCP_LISTEN entry on the same port',
      TCP4_HEADER,
      `${TCP6_HEADER}${tcp6Row(0, 6800, '0A')}`
    ],
    ['a missing /proc/net/tcp table', null, TCP6_HEADER],
    ['a malformed /proc/net/tcp header', 'unexpected header\n', TCP6_HEADER],
    ['a truncated /proc/net/tcp row', `${TCP4_HEADER}   0: truncated\n`, TCP6_HEADER]
  ] as const)('stays UNKNOWN (fail-closed) when faced with %s', async (_label, tcp4, tcp6) => {
    const root = tempDir()
    const metaPath = writeRuntimeMeta(root, 'ws://127.0.0.1:6800', '/tmp/missing.sock')
    const procNetDir = makeProcNet(tcp4, tcp6)

    expect(
      await runInlineProbe({
        metaPath,
        lockPath: join(root, 'orcad.lock'),
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('UNKNOWN')
  })

  it('stays UNKNOWN off WSL, inside a nested container namespace, or on a shared/non-root disk', async () => {
    const procNetDir = makeProcNet(TCP4_HEADER, TCP6_HEADER)
    const root = tempDir()
    const metaPath = writeRuntimeMeta(root, 'ws://127.0.0.1:6800', '/tmp/missing.sock')
    const lockPath = join(root, 'orcad.lock')

    for (const wsl of [
      { wslInterop: false, env: {} },
      { procSelfStatus: NESTED_NS_STATUS },
      { procSelfStatus: null },
      { rootDev: 2049, dataDev: 4096 },
      { rootDev: 2049, dataDev: 2049, sourceDev: 4096 }
    ]) {
      expect(
        await runInlineProbe({
          metaPath,
          lockPath,
          procNetDir,
          unixError: 'ENOENT',
          tcpBehavior: 'stall-before-connect',
          wsl
        })
      ).toBe('UNKNOWN')
    }
  })

  it('stays UNKNOWN for non-loopback peers, hung mirrored/live peers after connect, or Windows named-pipe metadata', async () => {
    const procNetDir = makeProcNet(TCP4_HEADER, TCP6_HEADER)

    const remoteDir = tempDir()
    const remoteMeta = writeRuntimeMeta(remoteDir, 'ws://192.168.1.5:6800', '/tmp/missing.sock')
    expect(
      await runInlineProbe({
        metaPath: remoteMeta,
        lockPath: join(remoteDir, 'orcad.lock'),
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('UNKNOWN')

    const hungDir = tempDir()
    const hungMeta = writeRuntimeMeta(hungDir, 'ws://127.0.0.1:6800', '/tmp/missing.sock')
    expect(
      await runInlineProbe({
        metaPath: hungMeta,
        lockPath: join(hungDir, 'orcad.lock'),
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'hang-after-connect'
      })
    ).toBe('UNKNOWN')

    const winDir = tempDir()
    const winMeta = writeRuntimeMeta(winDir, 'ws://127.0.0.1:6800', undefined, [
      { kind: 'named-pipe', endpoint: '\\\\.\\pipe\\orca-runtime' }
    ])
    expect(
      await runInlineProbe({
        metaPath: winMeta,
        lockPath: join(winDir, 'orcad.lock'),
        procNetDir,
        unixError: 'ENOENT',
        tcpBehavior: 'stall-before-connect'
      })
    ).toBe('UNKNOWN')
  })

  it.skipIf(process.platform === 'win32')(
    'falls back to run-script when an older AOT slot binary answers UNKNOWN',
    () => {
      const root = tempDir()
      const slotDir = join(root, 'slot')
      const userDataDir = join(root, 'data')
      mkdirSync(slotDir, { recursive: true })
      mkdirSync(userDataDir, { recursive: true })
      writeFileSync(join(slotDir, '.aot'), '1')
      writeFileSync(join(userDataDir, 'orca-runtime.json'), '{}')
      const fakeBin = join(slotDir, 'orcad')
      writeFileSync(
        fakeBin,
        [
          '#!/bin/sh',
          'if [ "$1" = "--orca-internal-child" ] && [ "$2" = "cross-ns-socket-probe" ]; then',
          '  echo UNKNOWN',
          '  exit 0',
          'fi',
          'if [ "$1" = "--orca-internal-child" ] && [ "$2" = "run-script" ]; then',
          '  echo REFUSED',
          '  exit 0',
          'fi',
          'exit 1',
          ''
        ].join('\n'),
        { mode: 0o755 }
      )

      const cmd = posixCrossNamespaceDeadProbeCommand(
        getRemoteHostPlatform('linux-x64'),
        userDataDir,
        slotDir,
        '',
        { useSlotRuntimeFn: `orcad_runtime='${fakeBin}'` }
      )
      const res = spawnSync('/bin/sh', ['-c', cmd], { encoding: 'utf8' })
      expect(res.status).toBe(0)
      expect(res.stdout.trim()).toBe('REFUSED')
    }
  )
})
