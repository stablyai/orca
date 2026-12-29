import { EventEmitter, once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, connect, type Server } from 'node:net'
import { PassThrough, Writable } from 'node:stream'
import { Client } from 'ssh2'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BrowserNetworkTunnelStreamFrameDecoder,
  BrowserNetworkTunnelStreamFrameWriter
} from '../../../../shared/browser/network/tunnels/browser-network-tunnel-stream-framing'
import { BrowserNetworkTunnelSession } from '../tunnels/browser-network-tunnel-session'
import { openExecutionRouteSocketAsDuplex } from '../tunnels/execution-route-socket-duplex'
import {
  BROWSER_NETWORK_RELAY_FLOW_CONTROL,
  BROWSER_NETWORK_RELAY_WRITER_LIMITS
} from '../tunnels/browser-network-tunnel-stream-state'
import type { BrowserNetworkRelayChild } from './browser-network-relay-launch'
import { attachBrowserNetworkRelayTunnel } from './browser-network-relay-tunnel'
import { SshConnection } from '../../../ssh/connection/ssh-connection'
import { resolveSshBrowserNetworkExecutionRoute } from './ssh-browser-network-execution-route'
import * as browserEgress from './ssh-browser-egress-probe'
import { writeSshTestClient } from '../../../ssh/system-transport/testing/ssh-client.test-fixture'

let sink: Server | undefined

afterEach(() => {
  sink?.close()
})

// The relay's end, wired as src/wsl-guest/wsl-browser-network-relay.ts wires it.
function relayOverPausablePipe() {
  const stdout = new PassThrough()
  const held: (() => void)[] = []
  let paused = false
  const relayWriter = new BrowserNetworkTunnelStreamFrameWriter(
    (bytes, callback) => stdout.write(bytes, callback),
    () => {},
    BROWSER_NETWORK_RELAY_WRITER_LIMITS
  )
  const session = new BrowserNetworkTunnelSession({
    tunnelGeneration: 1,
    flowControl: BROWSER_NETWORK_RELAY_FLOW_CONTROL,
    connect: (target) => connect({ ...target, allowHalfOpen: true }),
    sendBinary: (frame) => relayWriter.send(frame),
    onClose: () => {}
  })
  const decoder = new BrowserNetworkTunnelStreamFrameDecoder(
    (frame) => session.handleBinary(frame),
    () => {}
  )
  // A slow SSH pipe: the desktop's writes complete only once the host reads them.
  const stdin = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      const deliver = (): void => {
        decoder.feed(chunk)
        callback()
      }
      if (paused) {
        held.push(deliver)
      } else {
        deliver()
      }
    }
  })
  const child: BrowserNetworkRelayChild = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr: new PassThrough(),
    kill: () => session.close()
  })
  return {
    child,
    pause: () => {
      paused = true
    },
    heldWrites: () => held.length,
    resume: () => {
      paused = false
      for (const deliver of held.splice(0)) {
        deliver()
      }
    }
  }
}

it.skipIf(process.platform === 'win32')(
  'keeps rerouted browser data private when a login or forward is refused',
  async ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-browser-ssh-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const sshPath = join(dir, 'ssh')
    writeSshTestClient(
      sshPath,
      `#!/bin/sh
echo "$*" >> "$0.log"
case " $* " in
  *" -W 0.0.0.0:9 "*)
    case " $* " in
      *" -S none "*)
        if test -f "$0.policy"; then cat "$0.policy" >&2; exit 255; fi ;;
    esac
    if test -f "$0.refused"; then
      cat "$0.refused" >&2
    else
      echo 'channel 0: open failed: connect failed: connection refused' >&2
    fi
    exit 255 ;;
  *" -W 127.0.0.1:1 "*) echo 'channel 0: open failed: connect failed: Connection refused' >&2; exit 255 ;;
  *" -W 127.0.0.1:2 "*) echo 'Permission denied (publickey).' >&2; exit 255 ;;
  *" -W 127.0.0.1:3 "*)
    echo 'debug1: channel 0: new stdio-forward [stdio-forward]' >&2
    echo 'debug2: channel 1: open confirm rwindow 64 rmax 64' >&2
    exec cat ;;
  *" -W 127.0.0.1:4 "*)
    echo 'debug1: mux_client_request_stdio_fwd: master session id: 2' >&2
    exec cat ;;
  *" -W 127.0.0.1:"*)
    echo 'debug1: channel 0: new stdio-forward [stdio-forward]' >&2
    echo 'debug2: channel 0: open confirm rwindow 64 rmax 64' >&2
    printf 'private channel' ;;
  *) exit 1 ;;
esac
`
    )
    const connection = new SshConnection(
      { id: 'target', host: 'fixture', label: 'fixture', port: 22, username: 'test' },
      { onStateChange: () => {} }
    )
    vi.spyOn(connection, 'getState').mockReturnValue({
      ...connection.getState(),
      status: 'connected'
    })
    vi.spyOn(connection, 'usesSystemSshTransport').mockReturnValue(true)
    const denied = new Error('Host key verification failed')
    const check = vi.fn(async () => undefined)
    vi.spyOn(connection, 'getSystemSshBuildArgsOptions').mockReturnValue({
      sshPath,
      hostKeyPolicy: { strict: true, knownHostsKey: 'browser', refreshTrust: check }
    })
    const dynamic = vi.fn(async () => {
      throw new Error('unexpected dynamic listener')
    })
    const launchHostRelay = vi.fn(async () => relayOverPausablePipe().child)
    const readHostProxyEnvironment = vi.fn(async () => ({}))
    const trackSshCredentialWait = vi.fn()
    const releaseAuthority = vi.fn()
    const resolveRoute = (allowSshCredentialPrompts = true) =>
      resolveSshBrowserNetworkExecutionRoute(
        {
          runtimeId: 'runtime',
          runtimeRevision: 1,
          allowSshCredentialPrompts,
          trackSshCredentialWait,
          executionHost: {
            kind: 'ssh',
            targetId: 'target',
            providerEpoch: 'epoch',
            connectionGeneration: 1
          }
        },
        {
          connectionManager: { getConnection: () => connection },
          isCurrentAuthority: () => true,
          registerAuthorityAbort: () => releaseAuthority,
          readHostProxyEnvironment,
          startDynamicForward: dynamic,
          launchHostRelay
        }
      )
    check.mockRejectedValueOnce(denied)
    await expect(resolveRoute()).rejects.toBe(denied)
    expect(launchHostRelay).not.toHaveBeenCalled()
    sink = createServer((socket) => socket.end('through relay'))
    await new Promise<void>((resolve) => sink!.listen(0, '127.0.0.1', resolve))
    const address = sink.address()
    if (!address || typeof address === 'string') {
      throw new Error('sink did not bind')
    }
    const receive = (route: Awaited<ReturnType<typeof resolveRoute>>, port: number) => {
      const socket = route.connect({ host: '127.0.0.1', port })
      return new Promise<string>((resolve, reject) => {
        const chunks: Uint8Array[] = []
        socket.on('error', reject)
        socket.on('data', (bytes) => chunks.push(bytes))
        socket.on('end', () => resolve(Buffer.concat(chunks).toString()))
      })
    }
    const direct = await resolveRoute()
    try {
      expect(await receive(direct, address.port)).toBe('private channel')
      const dial = (port: number, connectTimeoutMs?: number) =>
        openExecutionRouteSocketAsDuplex(direct.connect({ host: '127.0.0.1', port }), {
          connectTimeoutMs
        })
      await expect(dial(1)).rejects.toThrow('SSH')
      await expect(dial(2)).rejects.toThrow('SSH')
      await expect(dial(3, 150)).rejects.toThrow('browser_local_route_connect_timeout')
      const echo = await dial(4)
      try {
        const reply = once(echo, 'data')
        echo.write('client speaks first')
        expect((await reply)[0].toString()).toBe('client speaks first')
      } finally {
        echo.destroy()
      }
      expect(launchHostRelay).not.toHaveBeenCalled()
      expect(check.mock.calls.length).toBeGreaterThanOrEqual(3)
      const args = readFileSync(`${sshPath}.log`, 'utf8').trim().split('\n')
      for (const line of args) {
        expect(line).toContain('ClearAllForwardings=yes')
        expect(line).toContain(' -W ')
      }
    } finally {
      await direct.close()
    }
    // An ssh2 probe and its relay commands share the authenticated client.
    const client = vi.spyOn(connection, 'getClient').mockReturnValue(new Client())
    const refusal = vi.spyOn(browserEgress, 'probeSsh2BrowserEgress').mockResolvedValue('refused')
    const relay = await resolveRoute()
    try {
      expect(await receive(relay, address.port)).toBe('through relay')
    } finally {
      await relay.close()
    }
    expect(relay.isValid()).toBe(false)
    launchHostRelay.mockRejectedValueOnce(new Error('Relay unavailable'))
    const blocked = await resolveRoute()
    try {
      expect(blocked.forwardingBlocked).toBe(true)
    } finally {
      await blocked.close()
      refusal.mockRestore()
      client.mockRestore()
    }
    // A failed probe can be a closed port or a failed login. Neither grants
    // permission to move destination decisions out of the SSH forward.
    for (const message of [
      'Stdio forwarding request failed: Session open refused by peer',
      'The silent login ended without a forwarding response',
      'open failed: administratively prohibited',
      'channel 0: open failed: connect failed: closed\nchannel 1: open failed: administratively prohibited: refused'
    ]) {
      writeFileSync(`${sshPath}.refused`, message)
      const route = await resolveRoute()
      try {
        expect(route.forwardingBlocked).not.toBe(true)
        expect(await receive(route, address.port)).toBe('private channel')
      } finally {
        await route.close()
      }
      expect(route.isValid()).toBe(false)
    }
    expect(dynamic).not.toHaveBeenCalled()
    writeFileSync(`${sshPath}.refused`, 'Permission denied (publickey).')
    await expect(resolveRoute()).rejects.toThrow('browser_tunnel_execution_host_unavailable')
    writeFileSync(`${sshPath}.refused`, 'The silent login ended without a forwarding response')
    const login = connection.getSystemSshBuildArgsOptions()
    const waits: { elapsed: number }[] = []
    const disposed = vi.fn()
    vi.spyOn(connection, 'getSystemSshBuildArgsOptions').mockReturnValue({
      ...login,
      createCredentialWait: () => {
        const timer = { elapsed: 0 }
        waits.push(timer)
        return {
          env: { SSH_ASKPASS: join(dir, 'fixture-askpass') },
          elapsedMs: () => timer.elapsed,
          dispose: () => disposed(timer)
        }
      },
      env: { SSH_ASKPASS: join(dir, 'fixture-askpass') }
    })
    // A paired lease cannot authorize a direct connection when reading the proxy failed.
    releaseAuthority.mockClear()
    readHostProxyEnvironment.mockRejectedValueOnce(new Error('Permission denied (publickey).'))
    await expect(resolveRoute(false)).rejects.toThrow('browser_tunnel_execution_host_unavailable')
    expect(releaseAuthority).toHaveBeenCalled()
    const paired = await resolveRoute(false)
    try {
      expect(readHostProxyEnvironment).toHaveBeenLastCalledWith(
        connection,
        expect.any(AbortSignal),
        { nonInteractive: true }
      )
      expect(await receive(paired, address.port)).toBe('private channel')
      expect(readFileSync(`${sshPath}.log`, 'utf8').trim().split('\n').at(-1)).toContain(
        'BatchMode=yes'
      )
      expect(waits).toHaveLength(0)
      expect(trackSshCredentialWait).not.toHaveBeenCalled()
    } finally {
      await paired.close()
    }
    writeFileSync(`${sshPath}.refused`, 'Permission denied (publickey).')
    await expect(resolveRoute(false)).rejects.toThrow('browser_tunnel_execution_host_unavailable')
    const asking = await resolveRoute()
    try {
      expect(readHostProxyEnvironment).toHaveBeenLastCalledWith(
        connection,
        expect.any(AbortSignal),
        { credentialWait: expect.objectContaining({ elapsedMs: expect.any(Function) }) }
      )
      expect(trackSshCredentialWait).toHaveBeenCalledOnce()
      expect(disposed).toHaveBeenCalledWith(waits[0])
      expect(await receive(asking, address.port)).toBe('private channel')
      const args = readFileSync(`${sshPath}.log`, 'utf8').trim().split('\n')
      expect(args.at(-2)).toContain('BatchMode=yes')
      expect(args.at(-1)).toContain('BatchMode=no')
      expect(launchHostRelay).toHaveBeenCalledTimes(2)
      // An unrelated stalled stream must still close while its peer is prompting.
      vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
      const dial = (port: number) =>
        openExecutionRouteSocketAsDuplex(asking.connect({ host: '127.0.0.1', port }))
      const stalled = expect(dial(3)).rejects.toThrow('browser_local_route_connect_closed')
      const opening = dial(4)
      waits.at(-1)!.elapsed = 11_000
      vi.advanceTimersByTime(11_000)
      const accepted = await opening
      accepted.destroy()
      await stalled
    } finally {
      vi.useRealTimers()
      await asking.close()
    }
    // A successful probe may have used a master which expires before the next
    // request. Only the owner can authorize a fresh login on the cached route.
    writeFileSync(`${sshPath}.refused`, 'channel 0: open failed: connect failed: refused')
    for (const owner of [false, true]) {
      const route = await resolveRoute(owner)
      try {
        expect(await receive(route, address.port)).toBe('private channel')
        const args = readFileSync(`${sshPath}.log`, 'utf8').trim().split('\n')
        expect(args.at(-2)).toContain('BatchMode=yes')
        expect(args.at(-1)).toContain(owner ? 'BatchMode=no' : 'BatchMode=yes')
      } finally {
        await route.close()
      }
    }
    // A second login's policy cannot interpret a generic mux response.
    launchHostRelay.mockClear()
    vi.spyOn(connection, 'getSystemSshBuildArgsOptions').mockReturnValue({
      ...login,
      loginSocket: join(dir, 'fixture-master')
    })
    writeFileSync(
      `${sshPath}.refused`,
      'Stdio forwarding request failed: Session open refused by peer'
    )
    writeFileSync(
      `${sshPath}.policy`,
      'channel 0: open failed: administratively prohibited: refused'
    )
    writeFileSync(`${sshPath}.log`, '')
    const shared = await resolveRoute(false)
    try {
      expect(launchHostRelay).not.toHaveBeenCalled()
      expect(readFileSync(`${sshPath}.log`, 'utf8')).not.toContain('-S none')
      expect(await receive(shared, address.port)).toBe('private channel')
    } finally {
      await shared.close()
    }
    // A standalone -W login cannot vouch for a later exec login either.
    vi.spyOn(connection, 'getSystemSshBuildArgsOptions').mockReturnValue({
      ...login,
      env: { SSH_ASKPASS: join(dir, 'fixture-askpass') }
    })
    for (const owner of [false, true]) {
      const standalone = await resolveRoute(owner)
      try {
        expect(launchHostRelay).not.toHaveBeenCalled()
        expect(standalone.forwardingBlocked).toBeUndefined()
        expect(await receive(standalone, address.port)).toBe('private channel')
        expect(readFileSync(`${sshPath}.log`, 'utf8').trim().split('\n').at(-1)).toContain(
          owner ? 'BatchMode=no' : 'BatchMode=yes'
        )
      } finally {
        await standalone.close()
      }
    }
    // An existing system SSH host has an askpass bridge even without an Orca host-key policy.
    vi.spyOn(connection, 'getSystemSshBuildArgsOptions').mockReturnValue({
      sshPath,
      env: { SSH_ASKPASS: join(dir, 'fixture-askpass') }
    })
    readHostProxyEnvironment.mockRejectedValueOnce(new Error('Permission denied (publickey).'))
    await expect(resolveRoute(false)).rejects.toThrow('browser_tunnel_execution_host_unavailable')
    expect(readHostProxyEnvironment).toHaveBeenLastCalledWith(connection, expect.any(AbortSignal), {
      nonInteractive: true
    })
    expect(dynamic).not.toHaveBeenCalled()
    await connection.disconnect()
  }
)

it('keeps every stream alive while a slow pipe backs up many concurrent uploads', async () => {
  let received = 0
  sink = createServer((socket) => socket.on('data', (bytes: Buffer) => (received += bytes.length)))
  await new Promise<void>((resolve) => sink!.listen(0, '127.0.0.1', resolve))
  const address = sink.address()
  if (!address || typeof address === 'string') {
    throw new Error('sink did not bind')
  }
  const relay = relayOverPausablePipe()
  const tunnel = attachBrowserNetworkRelayTunnel(relay.child)
  const streams = await Promise.all(
    Array.from({ length: 8 }, () => tunnel.open({ host: '127.0.0.1', port: address.port }))
  )

  relay.pause()
  const upload = Buffer.alloc(1024 * 1024, 1)
  for (const stream of streams) {
    stream.write(upload)
  }
  await vi.waitFor(() => expect(relay.heldWrites()).toBeGreaterThan(0))
  for (let turn = 0; turn < 10; turn++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  expect(tunnel.isValid()).toBe(true)

  relay.resume()
  await vi.waitFor(() => expect(received).toBe(8 * upload.length), { timeout: 10_000 })
  expect(tunnel.isValid()).toBe(true)
  tunnel.close()
})
