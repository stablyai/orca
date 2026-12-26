import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { createServer as createTcpServer, type Server as TcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshConnection } from '../connection/ssh-connection'
import type { SystemSshBuildArgsOptions } from '../system-transport/system-ssh-args'
import {
  buildMuxedLocalForwardArgs,
  tryStartMuxedSystemSshPortForward
} from '../system-transport/forwarding/system-ssh-muxed-forward'
import {
  buildControlPathQueryArgs,
  buildControlPathScopeProbeArgs,
  buildMuxedLocalForwardCancelArgs,
  cancelMuxedLocalForward,
  formatSshForwardSpec
} from '../system-transport/forwarding/system-ssh-muxed-forward-cancel'
import { SshPortForwardManager } from './ssh-port-forward'
import type { PortForwardStartOptions } from './ssh-port-forward-provider'
import { SystemSshPortForwardProvider } from './system-ssh-port-forward-provider'

type FakeSshReply = { code: number; stdout?: string; stderr?: string; delayMs?: number }
type FakeSshHandler = (args: string[]) => Promise<FakeSshReply> | FakeSshReply

const BASE_TARGET: SshTarget = {
  id: 'linux-box',
  label: 'linux-box',
  source: 'ssh-config',
  configHost: 'linux-box',
  host: 'linux-box.example.com',
  port: 22,
  username: 'dev'
}

function makeConnection(
  target: SshTarget,
  buildArgsOptions: SystemSshBuildArgsOptions = {}
): SshConnection {
  const stub: Pick<
    SshConnection,
    | 'getClient'
    | 'usesSystemSshTransport'
    | 'getTarget'
    | 'getSystemSshBuildArgsOptions'
    | 'isDisposed'
  > = {
    getClient: () => null,
    usesSystemSshTransport: () => true,
    getTarget: () => target,
    getSystemSshBuildArgsOptions: () => buildArgsOptions,
    isDisposed: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements every SshConnection method SystemSshPortForwardProvider calls
  return stub as SshConnection
}

function startOptions(
  id: string,
  overrides: Partial<PortForwardStartOptions> = {}
): PortForwardStartOptions {
  return {
    id,
    connectionId: 'conn-1',
    localHost: '127.0.0.1',
    localPort: 0,
    remoteHost: '127.0.0.1',
    remotePort: 8000,
    label: 'http://127.0.0.1:8000/',
    ...overrides
  }
}

function listenTcp(port: number): Promise<TcpServer> {
  return new Promise((resolve, reject) => {
    const server = createTcpServer((socket) => socket.end())
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

function closeServer(server: TcpServer | HttpServer): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()))
}

function argAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag)
  return index === -1 ? undefined : args[index + 1]
}

describe('IPv6 forward spec and manual probe args', () => {
  it('brackets bare IPv6 remote hosts in -O forward and -O cancel args', () => {
    expect(formatSshForwardSpec(4100, '::1', 8000)).toBe('127.0.0.1:4100:[::1]:8000')
    expect(formatSshForwardSpec(4100, '[::1]', 8000)).toBe('127.0.0.1:4100:[::1]:8000')
    expect(buildMuxedLocalForwardArgs('/tmp/m.sock', 4100, '::1', 8000)).toContain(
      '127.0.0.1:4100:[::1]:8000'
    )
    expect(buildMuxedLocalForwardCancelArgs('/tmp/m.sock', 4100, '::1', 8000)).toContain(
      '127.0.0.1:4100:[::1]:8000'
    )
  })

  it('overrides -p and user destination for manual non-22 targets in scope probes', () => {
    const manualTarget: SshTarget = {
      id: 'manual-box',
      label: 'manual-box',
      source: 'manual',
      host: 'manual.example.com',
      port: 2222,
      username: 'dev'
    }
    const queryArgs = buildControlPathQueryArgs(manualTarget)
    const portProbe = buildControlPathScopeProbeArgs(manualTarget, queryArgs, 'port', '65535')
    expect(portProbe).toContain('Port=65535')
    expect(portProbe).toContain('65535')
    expect(portProbe).not.toContain('2222')
    expect(portProbe.some((arg) => arg.startsWith('ControlPath='))).toBe(false)

    const userProbe = buildControlPathScopeProbeArgs(
      manualTarget,
      queryArgs,
      'user',
      'orca-controlpath-probe-user'
    )
    expect(userProbe).toContain('User=orca-controlpath-probe-user')
    expect(userProbe).toContain('orca-controlpath-probe-user@manual.example.com')
    expect(userProbe).not.toContain('dev@manual.example.com')
  })
})

describe.skipIf(process.platform === 'win32')(
  'SystemSshPortForwardProvider ControlMaster fallback',
  () => {
    const originalSshPath = process.env.ORCA_SYSTEM_SSH_PATH
    let tempDir = ''
    let rpcServer: HttpServer | null = null
    let handler: FakeSshHandler = () => ({ code: 255, stderr: 'unhandled\n' })
    const invocations: string[][] = []
    const listeners = new Map<string, TcpServer>()

    beforeEach(async () => {
      invocations.length = 0
      tempDir = mkdtempSync(join(tmpdir(), 'orca-ssh-mux-forward-test-'))
      rpcServer = createHttpServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf-8'))
          const args =
            Array.isArray(parsed) &&
            parsed.every((item): item is string => typeof item === 'string')
              ? parsed
              : []
          invocations.push(args)
          Promise.resolve(handler(args)).then(
            (reply) => {
              res.writeHead(200, { 'content-type': 'application/json' })
              res.end(JSON.stringify(reply))
            },
            (error) => {
              res.writeHead(500)
              res.end(String(error))
            }
          )
        })
      })
      await new Promise<void>((resolve) => rpcServer!.listen(0, '127.0.0.1', resolve))
      const address = rpcServer.address()
      const rpcPort = typeof address === 'object' && address ? address.port : 0
      const scriptPath = join(tempDir, 'fake-ssh')
      writeFileSync(
        scriptPath,
        [
          `#!${process.execPath}`,
          `const http = require('node:http');`,
          `const body = JSON.stringify(process.argv.slice(2));`,
          `const req = http.request({ host: '127.0.0.1', port: ${rpcPort}, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {`,
          `  let data = ''; res.setEncoding('utf8');`,
          `  res.on('data', (chunk) => { data += chunk; });`,
          `  res.on('end', () => { const reply = JSON.parse(data); const finish = () => { if (reply.stdout) process.stdout.write(reply.stdout); if (reply.stderr) process.stderr.write(reply.stderr); process.exit(reply.code); }; if (reply.delayMs) setTimeout(finish, reply.delayMs); else finish(); });`,
          `});`,
          `req.end(body);`
        ].join('\n')
      )
      chmodSync(scriptPath, 0o755)
      process.env.ORCA_SYSTEM_SSH_PATH = scriptPath
    })

    afterEach(async () => {
      if (originalSshPath === undefined) {
        delete process.env.ORCA_SYSTEM_SSH_PATH
      } else {
        process.env.ORCA_SYSTEM_SSH_PATH = originalSshPath
      }
      for (const server of listeners.values()) {
        await closeServer(server)
      }
      listeners.clear()
      if (rpcServer) {
        await closeServer(rpcServer)
        rpcServer = null
      }
      if (tempDir) {
        rmSync(tempDir, { recursive: true, force: true })
        tempDir = ''
      }
    })

    function installActiveMasterHandler(
      controlPath: string,
      opts: {
        standaloneDelayMs?: number
        forwardDelayMs?: number
        controlPathMode?: 'scoped' | 'shared' | 'host-only'
        masterAlive?: () => boolean
        onCancel?: (spec: string) => FakeSshReply | null
        onCheck?: () => FakeSshReply | null
      } = {}
    ): void {
      const mode = opts.controlPathMode ?? 'scoped'
      handler = async (args) => {
        if (argAfter(args, '-S') === 'none') {
          return {
            code: 255,
            stderr: 'Permission denied (keyboard-interactive).\n',
            delayMs: opts.standaloneDelayMs
          }
        }
        if (args[0] === '-G') {
          const probeHost = args.includes('HostName=orca-controlpath-probe.invalid')
          const probePort = args.includes('Port=65535') || args.includes('Port=65534')
          const probeUser =
            args.includes('User=orca-controlpath-probe-user') ||
            args.includes('User=orca-controlpath-probe-user-2')
          let resolved = controlPath
          if (mode === 'scoped' && (probeHost || probePort || probeUser)) {
            resolved = `${controlPath}.${probeHost ? 'h' : probePort ? 'p' : 'u'}`
          } else if (mode === 'host-only' && probeHost) {
            resolved = `${controlPath}.h`
          }
          return { code: 0, stdout: `port 22\nuser dev\ncontrolpath ${resolved}\n` }
        }
        const ctl = argAfter(args, '-O')
        if (ctl === 'check') {
          const custom = opts.onCheck?.()
          if (custom) {
            return custom
          }
          return opts.masterAlive && !opts.masterAlive()
            ? { code: 255, stderr: 'Control socket connect: No such file or directory\n' }
            : { code: 0, stderr: 'Master running\n' }
        }
        if (ctl === 'forward') {
          if (opts.forwardDelayMs) {
            return { code: 0, delayMs: opts.forwardDelayMs }
          }
          const spec = argAfter(args, '-L') ?? ''
          const boundPort = Number.parseInt(spec.split(':')[1] ?? '0', 10)
          listeners.set(spec, await listenTcp(boundPort))
          return { code: 0 }
        }
        if (ctl === 'cancel') {
          const spec = argAfter(args, '-L') ?? ''
          const custom = opts.onCancel?.(spec)
          if (custom) {
            return custom
          }
          const server = listeners.get(spec)
          if (server) {
            listeners.delete(spec)
            await closeServer(server)
          }
          return { code: 0 }
        }
        return { code: 255, stderr: `unexpected args: ${args.join(' ')}\n` }
      }
    }

    it('does not fall back when allowMuxedFallback is false (default, used by managed tunnels)', async () => {
      installActiveMasterHandler('/tmp/orca-mux.sock')
      const provider = new SystemSshPortForwardProvider()

      await expect(
        provider.start(makeConnection(BASE_TARGET), startOptions('pf-default-off'))
      ).rejects.toThrow('Permission denied (keyboard-interactive)')

      expect(invocations).toHaveLength(1)
    })

    it('falls back to ControlMaster -O forward on keyboard-interactive auth failure and cancels only that forward on close', async () => {
      const controlPath = '/tmp/orca-mux-100%test.sock'
      const escapedControlPath = '/tmp/orca-mux-100%%test.sock'
      installActiveMasterHandler(controlPath)

      const provider = new SystemSshPortForwardProvider({ allowMuxedFallback: true })
      const started = await provider.start(makeConnection(BASE_TARGET), startOptions('pf-1'))

      expect(started.entry.localPort).toBeGreaterThan(0)
      expect(started.lastChannelOpenFailure?.()).toBeNull()

      const expectedSpec = `127.0.0.1:${started.entry.localPort}:127.0.0.1:8000`
      expect(invocations).toContainEqual([
        '-F',
        '/dev/null',
        '-S',
        escapedControlPath,
        '-O',
        'forward',
        '-L',
        expectedSpec,
        '--',
        'orca-muxed-forward'
      ])

      await started.close()
      await started.close()
      started.dispose()

      const cancelCalls = invocations.filter((args) => argAfter(args, '-O') === 'cancel')
      expect(cancelCalls).toEqual([
        [
          '-F',
          '/dev/null',
          '-S',
          escapedControlPath,
          '-O',
          'cancel',
          '-L',
          expectedSpec,
          '--',
          'orca-muxed-forward-cancel'
        ]
      ])
    })

    it('falls back on delayed (> 750ms) auth failures and recovers a surviving fixed-port muxed forward', async () => {
      installActiveMasterHandler('/tmp/orca-mux-delayed.sock', { standaloneDelayMs: 900 })
      const provider = new SystemSshPortForwardProvider({ allowMuxedFallback: true })

      const first = await provider.start(makeConnection(BASE_TARGET), startOptions('pf-delayed'))
      const savedPort = first.entry.localPort
      expect(savedPort).toBeGreaterThan(0)

      // Simulate crash recovery: listener stays held by the master on savedPort, then a new start reclaims it.
      installActiveMasterHandler('/tmp/orca-mux-delayed.sock')
      const recovered = await provider.start(
        makeConnection(BASE_TARGET),
        startOptions('pf-recovered', { localPort: savedPort })
      )
      expect(recovered.entry.localPort).toBe(savedPort)
      await recovered.close()
    })

    it('refuses shared literal and %h-only ControlPaths for both fallback and recovery cancellation', async () => {
      const provider = new SystemSshPortForwardProvider({ allowMuxedFallback: true })

      for (const controlPathMode of ['shared', 'host-only'] as const) {
        invocations.length = 0
        installActiveMasterHandler(`/tmp/${controlPathMode}.sock`, { controlPathMode })

        await expect(
          provider.start(makeConnection(BASE_TARGET), startOptions(`pf-${controlPathMode}`))
        ).rejects.toThrow('Permission denied (keyboard-interactive)')
        expect(invocations.some((args) => argAfter(args, '-O') === 'forward')).toBe(false)

        expect(await cancelMuxedLocalForward(BASE_TARGET, 4100, '127.0.0.1', 8000)).toBe(false)
        expect(invocations.some((args) => argAfter(args, '-O') === 'cancel')).toBe(false)
      }
    })

    it('cancels best-effort on -O forward timeout, and retains manager entry when close() fails until retry succeeds', async () => {
      installActiveMasterHandler('/tmp/orca-mux-timeout.sock', { forwardDelayMs: 500 })
      await expect(
        tryStartMuxedSystemSshPortForward(BASE_TARGET, 0, '127.0.0.1', 8000, {
          forwardTimeoutMs: 120
        })
      ).rejects.toThrow('timed out')
      expect(invocations.some((args) => argAfter(args, '-O') === 'cancel')).toBe(true)

      let failNextCancel = true
      installActiveMasterHandler('/tmp/orca-mux-cancel-retry.sock', {
        onCancel: () => {
          if (failNextCancel) {
            failNextCancel = false
            return { code: 0, stderr: 'master cancel forward request failed\n' }
          }
          return null
        }
      })
      const manager = new SshPortForwardManager({}, [
        new SystemSshPortForwardProvider({ allowMuxedFallback: true })
      ])
      const entry = await manager.addForward(
        'conn-1',
        makeConnection(BASE_TARGET),
        0,
        '127.0.0.1',
        8000
      )
      await expect(manager.removeForwardAndWait(entry.id)).rejects.toThrow('cancel failed')
      expect(manager.listForwards('conn-1')).toEqual([entry])

      await expect(manager.removeForwardAndWait(entry.id)).resolves.toEqual(entry)
      expect(manager.listForwards('conn-1')).toEqual([])
    })

    it('treats timed-out -O check as inconclusive (keeps entry), propagates in-flight close failure on removeAllForwards, and retries cleanup without resurrecting', async () => {
      let checks = 0
      installActiveMasterHandler('/tmp/orca-mux-inconclusive.sock', {
        onCheck: () => (++checks === 1 ? null : { code: 0, delayMs: 500 }),
        onCancel: () => ({ code: 0, stderr: 'master cancel forward request failed\n' })
      })
      const muxed = await tryStartMuxedSystemSshPortForward(BASE_TARGET, 0, '127.0.0.1', 8000, {
        forwardTimeoutMs: 120,
        livenessPollMs: 60_000
      })
      expect(muxed).not.toBeNull()
      await expect(muxed!.close()).rejects.toThrow('cancel failed')
      muxed!.dispose()

      let rejectClose: ((error: Error) => void) | null = null
      let closeCalls = 0
      let listenerReleased = false
      const manager = new SshPortForwardManager({}, [
        {
          canHandle: () => true,
          start: async (_conn, opts) => ({
            entry: {
              id: opts.id,
              connectionId: opts.connectionId,
              localPort: 4123,
              remoteHost: opts.remoteHost,
              remotePort: opts.remotePort
            },
            close: () => {
              closeCalls += 1
              if (closeCalls === 1) {
                return new Promise<void>((_resolve, reject) => {
                  rejectClose = reject
                })
              }
              listenerReleased = true
              return Promise.resolve()
            },
            dispose: () => undefined
          })
        }
      ])
      const entry = await manager.addForward(
        'conn-1',
        makeConnection(BASE_TARGET),
        4123,
        '127.0.0.1',
        8000
      )
      const inFlightRemove = manager.removeForwardAndWait(entry.id)
      const teardown = manager.removeAllForwards('conn-1')
      rejectClose!(new Error('cancel failed'))
      await expect(inFlightRemove).rejects.toThrow('cancel failed')
      await expect(teardown).rejects.toThrow('cancel failed')
      expect(manager.listForwards('conn-1')).toEqual([])
      expect(manager.heldLocalPorts()).toEqual([4123])
      expect(listenerReleased).toBe(false)

      await expect(manager.removeAllForwards('conn-1')).resolves.toBeUndefined()
      expect(closeCalls).toBe(2)
      expect(listenerReleased).toBe(true)
      expect(manager.listForwards('conn-1')).toEqual([])
      expect(manager.heldLocalPorts()).toEqual([])
    })

    it('notifies onUnexpectedClose once when the ControlMaster exits', async () => {
      let alive = true
      installActiveMasterHandler('/tmp/orca-mux-liveness.sock', { masterAlive: () => alive })
      const closedDetails: string[] = []

      const muxed = await tryStartMuxedSystemSshPortForward(BASE_TARGET, 0, '127.0.0.1', 8000, {
        livenessPollMs: 40,
        onUnexpectedClose: (detail) => closedDetails.push(detail)
      })
      expect(muxed).not.toBeNull()

      alive = false
      await vi.waitFor(() => expect(closedDetails).toHaveLength(1), {
        timeout: 2_000,
        interval: 25
      })
      expect(closedDetails[0]).toContain('ControlMaster')
      await muxed!.close()
    })

    it('honors opt-outs, non-auth errors, missing master, refused -O forward, and missing listener', async () => {
      const provider = new SystemSshPortForwardProvider({ allowMuxedFallback: true })
      handler = () => ({ code: 255, stderr: 'Permission denied (keyboard-interactive).\n' })
      await expect(
        provider.start(
          makeConnection({ ...BASE_TARGET, systemSshConnectionReuse: false }),
          startOptions('pf-optout-target')
        )
      ).rejects.toThrow('Permission denied (keyboard-interactive)')
      await expect(
        provider.start(
          makeConnection(BASE_TARGET, { disableControlMaster: true }),
          startOptions('pf-optout-conn')
        )
      ).rejects.toThrow('Permission denied (keyboard-interactive)')

      handler = () => ({ code: 255, stderr: 'ssh: Could not resolve hostname linux-box\n' })
      await expect(
        provider.start(makeConnection(BASE_TARGET), startOptions('pf-non-auth'))
      ).rejects.toThrow('Could not resolve hostname')

      installActiveMasterHandler('/tmp/orca-mux-down.sock', { masterAlive: () => false })
      await expect(
        provider.start(makeConnection(BASE_TARGET), startOptions('pf-no-master'))
      ).rejects.toThrow('Permission denied (keyboard-interactive)')

      handler = (args) => {
        if (argAfter(args, '-S') === 'none') {
          return { code: 255, stderr: 'Permission denied (keyboard-interactive).\n' }
        }
        if (args[0] === '-G') {
          const suffix = args.includes('HostName=orca-controlpath-probe.invalid')
            ? '.h'
            : args.includes('Port=65535')
              ? '.p'
              : args.includes('User=orca-controlpath-probe-user')
                ? '.u'
                : ''
          return { code: 0, stdout: `port 22\nuser dev\ncontrolpath /tmp/orca-mux${suffix}.sock\n` }
        }
        if (argAfter(args, '-O') === 'check') {
          return { code: 0 }
        }
        if (argAfter(args, '-O') === 'forward') {
          return { code: 0, stderr: 'Port forwarding failed\n' }
        }
        return { code: 255 }
      }
      await expect(
        provider.start(makeConnection(BASE_TARGET), startOptions('pf-refused'))
      ).rejects.toThrow('Port forwarding failed')
    })

    it('retains failed cleanup handle and propagates error when startup completes during teardown', async () => {
      let releaseStart!: () => void
      let closeCalls = 0
      const manager = new SshPortForwardManager({}, [
        {
          canHandle: () => true,
          start: async (_conn, opts) => {
            await new Promise<void>((resolve) => {
              releaseStart = resolve
            })
            return {
              entry: {
                id: opts.id,
                connectionId: opts.connectionId,
                localHost: opts.localHost,
                localPort: 4234,
                remoteHost: opts.remoteHost,
                remotePort: opts.remotePort,
                createdAt: Date.now()
              },
              close: async () => {
                closeCalls += 1
                if (closeCalls === 1) {
                  throw new Error('late-start cancel failed')
                }
              },
              dispose: () => {}
            }
          }
        }
      ])

      const starting = manager.addForward(
        'conn-late',
        makeConnection(BASE_TARGET),
        0,
        '127.0.0.1',
        8000
      )
      const teardown = manager.removeAllForwards('conn-late')
      releaseStart()

      await expect(starting).rejects.toThrow('late-start cancel failed')
      await expect(teardown).rejects.toThrow('late-start cancel failed')
      expect(manager.listForwards('conn-late')).toEqual([])
      expect(manager.heldLocalPorts()).toEqual([4234])

      await expect(manager.removeAllForwards('conn-late')).resolves.toBeUndefined()
      expect(closeCalls).toBe(2)
      expect(manager.listForwards('conn-late')).toEqual([])
      expect(manager.heldLocalPorts()).toEqual([])
    })
  }
)
