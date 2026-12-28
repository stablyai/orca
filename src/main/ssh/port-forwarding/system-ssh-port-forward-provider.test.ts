import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcadManagedTunnelTransportProvider } from '../../managed-server/lifecycle/orcad-managed-tunnel-transport'
import {
  ORCAD_STDIO_BRIDGE_DEPENDENCIES,
  OrcadStdioBridgePortForwardProvider
} from '../../managed-server/lifecycle/orcad-stdio-bridge-provider'
import {
  ORCAD_STDIO_BRIDGE_READY,
  ORCAD_STDIO_BRIDGE_REFUSED
} from '../../managed-server/lifecycle/orcad-stdio-bridge-script'
import { spawnLocalBridgeChannel } from '../../managed-server/lifecycle/orcad-stdio-bridge-test-channel'
import { OrcadStdioBridgeUnavailableError } from '../../orcad/diagnostics/orcad-host-unavailable'
import type { SshConnection } from '../connection/ssh-connection'
import { checkForwardChannel } from './ssh-tcp-forwarding-probe'
import type { StartedPortForward } from './ssh-port-forward-provider'
import {
  SharedLoginPortForwardProvider,
  SystemSshPortForwardProvider
} from './system-ssh-port-forward-provider'

// A jump host that refuses every new login, with a master that already logged in. A pipe, when made, holds that step.
const FAKE_SSH = `#!/bin/sh
echo "$*" >> "$0.log"
case " $* " in
  *" -G "*) echo 'hostname host'; echo 'controlpath /tmp/user%master' ;;
  *" ORCA-SYSTEM-SSH-OK "*)
    if [ -p "$0.probe" ]; then
      echo "$$" > "$0.running"
      exec cat "$0.probe"
    fi
    if [ -f "$0.denied" ]; then echo 'Permission denied (publickey).' >&2; exit 255; fi
    echo 'ORCA-SYSTEM-SSH-OK' ;;
  *" -W localhost:8000 "*)
    if [ -f "$0.early" ]; then exit 1; fi
    if [ -f "$0.quiet" ]; then
      case " $* " in
        *" LogLevel=DEBUG2 "*) cat "$0.quiet" >&2 ;;
      esac
      exec cat >/dev/null
    fi
    if [ -f "$0.failure" ]; then cat "$0.failure" >&2; exit 255; fi
    echo 'requested destination' ;;
  *" -O check "*)
    if [ -p "$0.probe" ]; then
      echo "$$" > "$0.running"
      exec cat "$0.probe"
    fi
    if [ -f "$0.gone" ]; then exit 1; fi
    if [ -f "$0.replaced" ]; then echo 'Master running (pid=1)' >&2
    else echo "Master running (pid=${process.pid})" >&2; fi ;;
  *" -O forward "*)
    if [ -f "$0.reconnects" ]; then : > "$0.replaced"; fi
    if [ -p "$0.join" ]; then echo asked > "$0.join"; read -r _ < "$0.join"; fi ;;
  *" -O "*) ;;
  *)
    if [ -f "$0.failure" ]; then cat "$0.failure" >&2
    else echo 'dev@jump: Permission denied (keyboard-interactive).' >&2; fi
    if [ -p "$0.login" ]; then read -r _ < "$0.login"; fi
    echo 'Connection closed by UNKNOWN port 65535' >&2
    exit 255 ;;
esac
`

describe.skipIf(process.platform === 'win32')('a host that refuses a second SSH login', () => {
  let bin: string
  let folder: string
  let sshPath: string

  beforeAll(() => {
    // A new executable's first launch on macOS can exceed the startup grace
    // period. Use one warmed client, with each test's state next to its symlink.
    bin = mkdtempSync(join(tmpdir(), 'orca-muxed-client-'))
    const client = join(bin, 'ssh')
    writeFileSync(client, FAKE_SSH, { mode: 0o755 })
    execFileSync(client, ['-G', 'host'], { timeout: 5_000 })
  })
  afterAll(() => rmSync(bin, { recursive: true, force: true }))

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'orca-muxed-forward-'))
    sshPath = join(folder, 'ssh')
    symlinkSync(join(bin, 'ssh'), sshPath)
  })

  afterEach(() => rmSync(folder, { recursive: true, force: true }))

  const connection = () => {
    const stub: Pick<
      SshConnection,
      | 'getTarget'
      | 'getSystemSshBuildArgsOptions'
      | 'sharedLoginSocketPath'
      | 'getConnectGeneration'
      | 'getClient'
      | 'usesSystemSshTransport'
    > = {
      getConnectGeneration: () => 1,
      getClient: () => null,
      usesSystemSshTransport: () => true,
      getTarget: () => ({ id: 'host', label: 'host', host: 'host', port: 22, username: 'dev' }),
      sharedLoginSocketPath: () => null,
      getSystemSshBuildArgsOptions: () => ({
        sshPath,
        resolvedConfig: {
          hostname: 'host',
          port: 22,
          identityFile: [],
          identitiesOnly: false,
          forwardAgent: false,
          proxyUseFdpass: false,
          controlMaster: 'auto',
          controlPath: '/tmp/user%master',
          controlPersist: 'no'
        }
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub has every SshConnection method start() calls
    return stub as SshConnection
  }
  const request = {
    id: 'pf-1',
    connectionId: 'host',
    localHost: '127.0.0.1' as const,
    localPort: 0,
    remoteHost: 'localhost',
    remotePort: 8000
  }
  const masterRequests = () =>
    readFileSync(`${sshPath}.log`, 'utf8')
      .split('\n')
      .filter((line) => line.includes(' -O '))

  it('leaves no forward behind on the master it joined, and touches no other', async () => {
    const forward = await new SharedLoginPortForwardProvider().start(connection(), request)
    await forward.close()

    const spec = `-L 127.0.0.1:${forward.entry.localPort}:localhost:8000`
    expect(masterRequests()).toEqual([
      '-F /dev/null -S /tmp/user%%master -O check -- orca-control-master-check',
      `-F /dev/null -S /tmp/user%%master -O forward ${spec} -- orca-control-master-forward`,
      '-F /dev/null -S /tmp/user%%master -O check -- orca-control-master-check',
      `-F /dev/null -S /tmp/user%%master -O cancel ${spec} -- orca-control-master-cancel`
    ])
  })

  it('leaves no forward on a master that a reconnect put on the socket during the join', async () => {
    writeFileSync(`${sshPath}.reconnects`, '')
    await expect(new SharedLoginPortForwardProvider().start(connection(), request)).rejects.toThrow(
      'System SSH port forward failed'
    )

    const [added, , cancelled] = masterRequests().slice(-3)
    expect(added).toContain('-O forward -L ')
    expect(cancelled).toBe(added?.replaceAll('forward', 'cancel'))
  })

  it('does not take a changed host key around its check through the live login', async () => {
    writeFileSync(`${sshPath}.failure`, 'Host key verification failed.\n')
    await expect(new SharedLoginPortForwardProvider().start(connection(), request)).rejects.toThrow(
      'System SSH port forward failed'
    )
    expect(masterRequests()).toEqual([])
  })

  it('does not attach a new forward to the former login after a trust change', async () => {
    writeFileSync(`${sshPath}.denied`, '')
    const conn = connection()
    const config = conn.getSystemSshBuildArgsOptions()
    vi.spyOn(conn, 'sharedLoginSocketPath').mockReturnValue(sshPath)
    vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
      ...config,
      loginSocket: join(folder, 'private'),
      hostKeyPolicy: {
        strict: true,
        knownHostsKey: 'earlier',
        refreshTrust: async () => ({ files: [], changed: true })
      }
    })
    await expect(new SharedLoginPortForwardProvider().start(conn, request)).rejects.toThrow(
      'System SSH port forward failed'
    )
    expect(masterRequests()).toEqual([])
  })

  it('binds a user forward on the admitted master with no session slots left', async () => {
    const conn = connection()
    const loginSocket = join(folder, 'private')
    vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
      sshPath,
      loginSocket,
      hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust: async () => undefined }
    })
    writeFileSync(`${sshPath}.denied`, '')
    const forward = await new SharedLoginPortForwardProvider().start(conn, request)
    try {
      expect(masterRequests()).toEqual([
        `-F /dev/null -S ${loginSocket} -O check -- orca-control-master-check`
      ])
      expect(readFileSync(`${sshPath}.log`, 'utf8')).not.toContain('echo ORCA-SYSTEM-SSH-OK')
      await expect(checkForwardChannel(forward)).resolves.toBe('allowed')
    } finally {
      await forward.close()
    }
  })

  it('checks a fresh login before reporting a fixed forward ready even under unchanged trust', async () => {
    const conn = connection()
    vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
      sshPath,
      hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust: async () => undefined }
    })
    writeFileSync(`${sshPath}.denied`, '')
    await expect(new SharedLoginPortForwardProvider().start(conn, request)).rejects.toThrow(
      'Permission denied'
    )
  })

  it.each(['login', 'master'])(
    'stops a pending %s forwarding probe on disconnect',
    async (kind) => {
      const conn = connection()
      const session = new AbortController()
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        sshPath,
        loginSocket: join(folder, 'private'),
        sessionSignal: session.signal,
        hostKeyPolicy: {
          strict: true,
          knownHostsKey: 'key',
          refreshTrust: async () => ({ files: [], changed: kind === 'login' })
        }
      })
      execFileSync('mkfifo', [`${sshPath}.probe`])
      const started = new SharedLoginPortForwardProvider().start(conn, request)
      const failed = expect(started).rejects.toThrow()
      try {
        await vi.waitFor(() => expect(existsSync(`${sshPath}.running`)).toBe(true))
      } finally {
        session.abort()
      }
      await failed
      expect(masterRequests()).toHaveLength(kind === 'master' ? 1 : 0)
      const pid = Number(readFileSync(`${sshPath}.running`, 'utf8'))
      expect(() => process.kill(pid, 0)).toThrow()
    }
  )

  it.each([
    ['dev@jump: Permission denied (publickey).', 'login-failed'],
    ['Connection closed before login completed.', 'login-failed'],
    ['', 'unverifiable'],
    ['channel 0: open failed: administratively prohibited: open failed', 'refused'],
    ['channel 0: open failed: connect failed: Connection refused', 'allowed']
  ])(
    'distinguishes a failed SSH login from a destination response: %s',
    async (diagnostic, outcome) => {
      const conn = connection()
      const config = conn.getSystemSshBuildArgsOptions()
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        ...config,
        hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust: async () => undefined }
      })
      writeFileSync(`${sshPath}.failure`, diagnostic)
      if (!diagnostic) {
        writeFileSync(`${sshPath}.early`, '')
      }
      const onUnexpectedClose = vi.fn()
      const forward = await new SharedLoginPortForwardProvider().start(conn, {
        ...request,
        onUnexpectedClose
      })
      try {
        expect(await checkForwardChannel(forward)).toBe(outcome)
        // No login is shared between these standalone channels.
        expect(onUnexpectedClose).not.toHaveBeenCalled()
        expect(forward.isLive?.(conn)).toBe(true)
      } finally {
        await forward.close()
      }
    }
  )

  it.each(['fixed', 'managed'])(
    'keeps the %s listener for a new trust check after one failed channel',
    async (kind) => {
      const conn = connection()
      const refreshTrust = vi.fn(async () => undefined)
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        sshPath,
        hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust }
      })
      const provider =
        kind === 'fixed' ? new SharedLoginPortForwardProvider() : new SystemSshPortForwardProvider()
      const onUnexpectedClose = vi.fn()
      const forward = await provider.start(conn, { ...request, onUnexpectedClose })
      try {
        refreshTrust.mockRejectedValueOnce(new Error('Host key verification failed'))
        await expect(checkForwardChannel(forward)).resolves.toBe('unverifiable')
        expect(onUnexpectedClose).not.toHaveBeenCalled()
        expect(forward.isLive?.(conn)).toBe(true)
        await expect(checkForwardChannel(forward)).resolves.toBe('allowed')
        const commands = readFileSync(`${sshPath}.log`, 'utf8').split('\n')
        expect(commands.filter((command) => command.includes(' -W '))).toHaveLength(1)
        expect(refreshTrust).toHaveBeenCalledTimes(3)
      } finally {
        await forward.close()
      }
    }
  )

  const muxRefusal = 'Stdio forwarding request failed: Session open refused by peer'
  it.each(['fixed', 'managed'])(
    'retires the %s listener only when the master that answered this request is gone',
    async (kind) => {
      const conn = connection()
      const loginSocket = join(folder, 'private')
      const refreshTrust = vi.fn(async () => undefined)
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        sshPath,
        loginSocket,
        hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust }
      })
      const provider =
        kind === 'fixed' ? new SharedLoginPortForwardProvider() : new SystemSshPortForwardProvider()
      const onUnexpectedClose = vi.fn()
      const forward = await provider.start(conn, { ...request, onUnexpectedClose })
      try {
        const checks = kind === 'fixed' ? masterRequests().length : 0
        writeFileSync(`${sshPath}.failure`, muxRefusal)
        await expect(checkForwardChannel(forward)).resolves.toBe('unverifiable')
        expect(masterRequests().slice(checks)).toEqual([
          `-F /dev/null -S ${loginSocket} -O check -- orca-control-master-check`
        ])
        expect(onUnexpectedClose).not.toHaveBeenCalled()
        expect(forward.isLive?.(conn)).toBe(true)
        rmSync(`${sshPath}.failure`)
        await expect(checkForwardChannel(forward)).resolves.toBe('allowed')
        expect(refreshTrust).toHaveBeenCalledTimes(3)
        writeFileSync(`${sshPath}.gone`, '')
        writeFileSync(`${sshPath}.failure`, muxRefusal)
        await expect(checkForwardChannel(forward)).resolves.toBe('login-failed')
        expect(onUnexpectedClose).toHaveBeenCalledOnce()
        expect(forward.isLive?.(conn)).toBe(false)
      } finally {
        await forward.close()
      }
    }
  )

  it.each(['fixed', 'managed'])(
    'keeps the %s listener after a standalone login fails at an expired master path',
    async (kind) => {
      const conn = connection()
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        sshPath,
        loginSocket: join(folder, 'private'),
        hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust: async () => undefined }
      })
      const provider = kind === 'fixed' ? new SharedLoginPortForwardProvider() : managedProvider()
      const onUnexpectedClose = vi.fn()
      const forward = await provider.start(conn, { ...request, onUnexpectedClose })
      try {
        const checks = masterRequests().length
        writeFileSync(`${sshPath}.gone`, '')
        writeFileSync(`${sshPath}.early`, '')
        await expect(checkForwardChannel(forward)).resolves.toBe('unverifiable')
        rmSync(`${sshPath}.early`)
        writeFileSync(`${sshPath}.failure`, 'Permission denied (publickey).')
        await expect(checkForwardChannel(forward)).resolves.toBe('login-failed')
        expect(onUnexpectedClose).not.toHaveBeenCalled()
        expect(forward.isLive?.(conn)).toBe(true)
        expect(masterRequests()).toHaveLength(checks)
        rmSync(`${sshPath}.failure`)
        await expect(checkForwardChannel(forward)).resolves.toBe('allowed')
      } finally {
        await forward.close()
      }
    }
  )

  function managedProvider(
    listenTimeoutMs?: number,
    duringProbe?: (forward: StartedPortForward) => Promise<void>,
    bridge?: OrcadStdioBridgePortForwardProvider
  ) {
    const provider = new SystemSshPortForwardProvider()
    return new OrcadManagedTunnelTransportProvider({
      forwards: [provider],
      askingForward: provider,
      stdio: bridge ?? { canHandle: () => false, start: vi.fn() },
      probe: async () => 'unverifiable',
      checkForward: async (forward, options) => {
        const result = checkForwardChannel(forward, { ...options, listenTimeoutMs })
        await duringProbe?.(forward)
        return result
      },
      reserveLocalPort: async () => {}
    })
  }

  it.each(['refused', 'unverified'])(
    'keeps a %s readiness result separate from another successful local connection',
    async (reason) => {
      const conn = connection()
      const probe = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const refreshTrust = vi
        .fn(async () => undefined)
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(async () => {
          probe.resolve()
          await release.promise
          if (reason === 'unverified') {
            throw new Error('Host key verification failed')
          }
          return undefined
        })
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        sshPath,
        loginSocket: join(folder, 'private'),
        hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust }
      })
      const managed = managedProvider(3000, async (forward) => {
        await probe.promise
        try {
          await expect(checkForwardChannel(forward)).resolves.toBe('allowed')
          writeFileSync(
            `${sshPath}.failure`,
            'channel 0: open failed: administratively prohibited: open failed'
          )
        } finally {
          release.resolve()
        }
      })
      const started = managed.start(conn, request)
      await expect(started.then((forward) => forward.close())).rejects.toThrow(
        reason === 'refused'
          ? 'sshd refused the forward channel'
          : 'the SSH forward channel did not answer'
      )
      expect(masterRequests()).toEqual([])
    }
  )

  it.each([true, false])(
    'requires confirmation of the exact standalone stream for a quiet managed destination (matching id %s)',
    async (matching) => {
      const conn = connection()
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        sshPath,
        hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust: async () => undefined }
      })
      writeFileSync(
        `${sshPath}.quiet`,
        [
          'debug1: channel 2: new stdio-forward [stdio-forward]',
          `debug2: channel ${matching ? 2 : 3}: open confirm rwindow 64 rmax 64`,
          ''
        ].join('\n')
      )
      const started = managedProvider(750).start(conn, request)
      if (!matching) {
        await expect(started).rejects.toThrow('no route')
        return
      }
      const forward = await started
      try {
        expect(forward.isLive?.(conn)).toBe(true)
        rmSync(`${sshPath}.quiet`)
        await expect(checkForwardChannel(forward)).resolves.toBe('allowed')
        expect(readFileSync(`${sshPath}.log`, 'utf8').trim().split('\n').at(-1)).not.toContain(
          'LogLevel=DEBUG2'
        )
      } finally {
        await forward.close()
      }
    }
  )

  it.each(['fixed', 'managed'])(
    'preserves the %s listener after an ambiguous standalone exit and rechecks trust on retry',
    async (kind) => {
      const conn = connection()
      let changed = false
      const refreshTrust = vi.fn(async () => (changed ? { files: [], changed } : undefined))
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        sshPath,
        loginSocket: kind === 'managed' ? join(folder, 'private') : undefined,
        hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust }
      })
      const provider = kind === 'fixed' ? new SharedLoginPortForwardProvider() : managedProvider()
      const onUnexpectedClose = vi.fn()
      const forward = await provider.start(conn, { ...request, onUnexpectedClose })
      try {
        // A managed binding already passed its readiness check. New trust
        // forbids using the old socket, as on a platform without multiplexing.
        changed = kind === 'managed'
        const previousChecks = refreshTrust.mock.calls.length
        writeFileSync(`${sshPath}.early`, '')
        await expect(checkForwardChannel(forward)).resolves.toBe('unverifiable')
        expect(forward.isLive?.(conn)).toBe(true)
        expect(onUnexpectedClose).not.toHaveBeenCalled()
        rmSync(`${sshPath}.early`)
        await expect(checkForwardChannel(forward)).resolves.toBe('allowed')
        expect(refreshTrust).toHaveBeenCalledTimes(previousChecks + 2)
        expect(masterRequests()).toEqual([])
        const calls = readFileSync(`${sshPath}.log`, 'utf8').trim().split('\n')
        expect(calls.slice(-2).every((args) => args.includes('-S none'))).toBe(true)
      } finally {
        await forward.close()
      }
    }
  )

  it.each(['fixed', 'managed'])(
    'keeps the %s listener available after an individual standalone login is denied',
    async (kind) => {
      const conn = connection()
      const refreshTrust = vi.fn(async () => undefined)
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        sshPath,
        hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust }
      })
      const provider = kind === 'fixed' ? new SharedLoginPortForwardProvider() : managedProvider()
      const onUnexpectedClose = vi.fn()
      const forward = await provider.start(conn, { ...request, onUnexpectedClose })
      try {
        const checks = refreshTrust.mock.calls.length
        writeFileSync(`${sshPath}.failure`, 'Permission denied (publickey).')
        await expect(checkForwardChannel(forward)).resolves.toBe('login-failed')
        expect(onUnexpectedClose).not.toHaveBeenCalled()
        expect(forward.isLive?.(conn)).toBe(true)
        rmSync(`${sshPath}.failure`)
        await expect(checkForwardChannel(forward)).resolves.toBe('allowed')
        expect(refreshTrust).toHaveBeenCalledTimes(checks + 2)
      } finally {
        await forward.close()
      }
    }
  )

  it('stops rechecking a bridge once it is known to be unavailable', async () => {
    const checkBridge = vi
      .fn()
      .mockResolvedValueOnce('unverifiable')
      .mockRejectedValue(new OrcadStdioBridgeUnavailableError('Missing runtime'))
    const bridge = new OrcadStdioBridgePortForwardProvider({
      ...ORCAD_STDIO_BRIDGE_DEPENDENCIES,
      checkBridge,
      resolveBridge: async () => ({ command: 'test', mode: 'raw', wrapCommand: false })
    })
    const candidate = await bridge.prepareFallback(connection(), request)
    expect(candidate?.ready).toBe(false)
    try {
      await expect(candidate?.recheck()).resolves.toBe(false)
      await expect(candidate?.recheck()).resolves.toBe(false)
      expect(checkBridge).toHaveBeenCalledTimes(2)
    } finally {
      candidate?.dispose()
    }
    await expect(bridge.prepareFallback(connection(), request)).resolves.toBeUndefined()
  })

  it('shares a pending bridge destination check and retries after it completes', async () => {
    const result = Promise.withResolvers<string>()
    const checkBridge = vi
      .fn()
      .mockResolvedValueOnce('refused')
      .mockReturnValueOnce(result.promise)
      .mockResolvedValue('running')
    const bridge = new OrcadStdioBridgePortForwardProvider({
      ...ORCAD_STDIO_BRIDGE_DEPENDENCIES,
      checkBridge,
      resolveBridge: async () => ({ command: 'test', mode: 'raw', wrapCommand: false })
    })
    const candidate = await bridge.prepareFallback(connection(), request)
    expect(candidate?.ready).toBe(false)
    try {
      const checks = [candidate?.recheck(), candidate?.recheck()]
      result.resolve('refused')
      expect(await Promise.all(checks)).toEqual([false, false])
      expect(checkBridge).toHaveBeenCalledTimes(2)
      await expect(candidate?.recheck()).resolves.toBe(true)
      expect(checkBridge).toHaveBeenCalledTimes(3)
    } finally {
      candidate?.dispose()
    }
  })

  it.each([
    'ready',
    'late',
    'unverifiable',
    'resolution-retry',
    'refused',
    'reconnected',
    'late-reconnected'
  ])(
    'switches after a generic mux refusal only if the bridge reaches orcad (%s)',
    async (outcome) => {
      let ready = outcome === 'ready' || outcome === 'reconnected'
      let generation = 1
      const conn = Object.assign(connection(), {
        getConnectGeneration: () => generation,
        exec: async () => {
          if (!ready && outcome === 'unverifiable') {
            throw new Error('Temporary channel interruption')
          }
          if (outcome === 'reconnected' || (outcome === 'late-reconnected' && ready)) {
            generation++
          }
          return spawnLocalBridgeChannel('/bin/sh', [
            '-c',
            `echo '${ready ? ORCAD_STDIO_BRIDGE_READY : ORCAD_STDIO_BRIDGE_REFUSED}'; exec cat`
          ])
        }
      })
      vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
        sshPath,
        loginSocket: join(folder, 'private'),
        hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust: async () => undefined }
      })
      const bridge = new OrcadStdioBridgePortForwardProvider({
        ...ORCAD_STDIO_BRIDGE_DEPENDENCIES,
        resolveBridge: async () => {
          if (!ready && outcome === 'resolution-retry') {
            throw new Error('Temporary resolution interruption')
          }
          return { command: 'test', mode: 'raw', wrapCommand: false }
        }
      })
      writeFileSync(`${sshPath}.failure`, muxRefusal)
      let original: StartedPortForward | undefined
      const start = managedProvider(
        undefined,
        async (forward) => {
          original = forward
        },
        bridge
      ).start(conn, request)
      if (outcome === 'reconnected') {
        await expect(start.then((forward) => forward.close())).rejects.toThrow('no longer current')
        return
      }
      const forward = await start
      try {
        expect(forward.entry.localPort).toBe(original?.entry.localPort)
        expect(original?.isLive?.(conn)).toBe(true)
        if (outcome === 'late-reconnected') {
          ready = true
          await expect(checkForwardChannel(forward)).resolves.toBe('unverifiable')
          expect(generation).toBe(2)
          return
        }
        if (outcome === 'late' || outcome === 'unverifiable' || outcome === 'resolution-retry') {
          ready = true
        }
        if (!ready) {
          rmSync(`${sshPath}.failure`)
        }
        const reply = await new Promise<string>((resolve, reject) => {
          const socket = connect(forward.entry.localPort, '127.0.0.1')
          socket.on('error', reject)
          socket.once('data', (data: Buffer) => {
            resolve(data.toString().trim())
            socket.destroy()
          })
          socket.once('close', () => resolve(''))
          socket.write('bridge echo')
        })
        expect(reply).toBe(ready ? 'bridge echo' : 'requested destination')
      } finally {
        await forward.close()
      }
    }
  )

  it('hands off an authenticated managed listener after an ambiguous mux response without a bridge', async () => {
    const conn = connection()
    vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
      sshPath,
      loginSocket: join(folder, 'private'),
      hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust: async () => undefined }
    })
    writeFileSync(`${sshPath}.failure`, muxRefusal)
    const forward = await managedProvider().start(conn, request)
    try {
      expect(forward.isLive?.(conn)).toBe(true)
      rmSync(`${sshPath}.failure`)
      await expect(checkForwardChannel(forward)).resolves.toBe('allowed')
    } finally {
      await forward.close()
    }
  })

  it.each([
    'Permission denied (publickey).',
    'Host key verification failed.',
    'channel 0: open failed: administratively prohibited: open failed'
  ])('does not use a live socket to dismiss an explicit refusal: %s', async (reason) => {
    const conn = connection()
    vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
      sshPath,
      loginSocket: join(folder, 'private'),
      hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust: async () => undefined }
    })
    writeFileSync(`${sshPath}.failure`, reason)
    await expect(managedProvider().start(conn, request)).rejects.toThrow('no route')
    expect(masterRequests()).toEqual([])
  })

  it('requires a current login after a trust change even when the previous socket would answer', async () => {
    const conn = connection()
    vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
      sshPath,
      loginSocket: join(folder, 'private'),
      hostKeyPolicy: {
        strict: true,
        knownHostsKey: 'key',
        refreshTrust: async () => ({ files: [], changed: true })
      }
    })
    writeFileSync(`${sshPath}.early`, '')
    await expect(managedProvider().start(conn, request)).rejects.toThrow('no route')
    expect(masterRequests()).toEqual([])
  })

  it('does not hand off a managed listener if trust checks prevent the channel from starting', async () => {
    const conn = connection()
    const refreshTrust = vi
      .fn(async () => undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('Host key verification failed'))
    vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
      sshPath,
      loginSocket: join(folder, 'private'),
      hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust }
    })
    await expect(managedProvider().start(conn, request)).rejects.toThrow('no route')
    expect(refreshTrust).toHaveBeenCalledTimes(2)
    expect(existsSync(`${sshPath}.log`)).toBe(false)
  })

  it('isolates rerouted forwards at launch even when configuration changes after admission', async () => {
    const conn = connection()
    const config = conn.getSystemSshBuildArgsOptions()
    const refreshTrust = vi.fn(async () => undefined)
    vi.spyOn(conn, 'getSystemSshBuildArgsOptions').mockReturnValue({
      ...config,
      hostKeyPolicy: { strict: true, knownHostsKey: 'key', refreshTrust }
    })
    const forward = await new SharedLoginPortForwardProvider().start(conn, request)
    try {
      const bytes = await new Promise<string>((resolve, reject) => {
        const socket = connect(forward.entry.localPort, '127.0.0.1')
        let received = ''
        socket.on('error', reject)
        socket.on('data', (chunk: Buffer) => {
          received += chunk.toString()
        })
        socket.on('end', () => resolve(received))
      })
      expect(bytes.trim()).toBe('requested destination')
      const args = readFileSync(`${sshPath}.log`, 'utf8').trim().split('\n')
      expect(args).toHaveLength(2)
      expect(args[0]).toContain('echo ORCA-SYSTEM-SSH-OK')
      expect(args[1]).toContain(' -W localhost:8000 ')
      expect(args.every((line) => line.includes('ClearAllForwardings=yes'))).toBe(true)
      expect(refreshTrust).toHaveBeenCalledTimes(2)
    } finally {
      await forward.close()
    }
  })

  it('joins on the same port when the refusal comes late, and a close meanwhile leaves nothing', async () => {
    const [login, join] = [`${sshPath}.login`, `${sshPath}.join`]
    execFileSync('mkfifo', [login, join])
    const onUnexpectedClose = vi.fn()
    const conn = connection()
    const forward = await new SharedLoginPortForwardProvider().start(conn, {
      ...request,
      onUnexpectedClose
    })
    await writeFile(login, 'refuse\n')
    await readFile(join)
    expect(forward.isLive?.(conn)).toBe(false)
    const closed = forward.close()
    await writeFile(join, 'added\n')
    await closed

    const spec = `-L 127.0.0.1:${forward.entry.localPort}:localhost:8000`
    expect(masterRequests().slice(-3)).toEqual([
      `-F /dev/null -S /tmp/user%%master -O forward ${spec} -- orca-control-master-forward`,
      '-F /dev/null -S /tmp/user%%master -O check -- orca-control-master-check',
      `-F /dev/null -S /tmp/user%%master -O cancel ${spec} -- orca-control-master-cancel`
    ])
    expect(onUnexpectedClose).not.toHaveBeenCalled()
  })

  it('reports an accepted login that ends, since a master on the same dead link would drop the forward unreported', async () => {
    const login = `${sshPath}.login`
    execFileSync('mkfifo', [login])
    writeFileSync(`${sshPath}.failure`, 'Timeout, server dev not responding.\n')
    const closed = Promise.withResolvers<string>()
    await new SharedLoginPortForwardProvider().start(connection(), {
      ...request,
      onUnexpectedClose: (_, reason) => closed.resolve(reason.kind)
    })
    await writeFile(login, 'drop\n')

    expect(await closed.promise).toBe('unexpected-exit')
    expect(masterRequests().filter((line) => line.includes('-O forward'))).toEqual([])
  })

  it('never cancels a forward the master may hold for the user on a busy port', async () => {
    const holder = createServer()
    await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
    try {
      const address = holder.address()
      const localPort = typeof address === 'object' && address ? address.port : 0
      await expect(
        new SharedLoginPortForwardProvider().start(connection(), { ...request, localPort })
      ).rejects.toMatchObject({ cause: 'EADDRINUSE' })
      expect(existsSync(`${sshPath}.log`)).toBe(false)
    } finally {
      holder.close()
    }
  })
})
