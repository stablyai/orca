import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, Socket, type Server } from 'node:net'
import { once } from 'node:events'

import { PassThrough } from 'node:stream'
import { Server as SshServer, utils } from 'ssh2'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { OrcadStdioBridgeUnavailableError } from '../../orcad/diagnostics/orcad-host-unavailable'
import { createOrcadBridgeSocketHandler } from './orcad-stdio-bridge-listener'
import {
  ORCAD_STDIO_BRIDGE_READY,
  orcadPosixStdioBridgeCommand,
  type OrcadStdioBridgeMode
} from './orcad-stdio-bridge-script'
import {
  ORCAD_STDIO_BRIDGE_DEPENDENCIES,
  OrcadStdioBridgePortForwardProvider
} from './orcad-stdio-bridge-provider'
import { OrcadStdioBridgeBase64Encoder, OrcadStdioBridgeDecoder } from './orcad-stdio-bridge-stream'
import { spawnLocalBridgeChannel, startEchoServer } from './orcad-stdio-bridge-test-channel'
import { ORCAD_WINDOWS_HOST_SCRIPT } from '../host-state/orcad-windows-host-script'
import { OrcadManagedTunnelTransportProvider } from './orcad-managed-tunnel-transport'
import { findSystemSsh } from '../../ssh/system-transport/system-ssh-binary'

import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import type { RemoteCommandChannel } from '../install/remote-install-transport'

const POSIX = process.platform !== 'win32'
let echo: { server: Server; port: number }
let scratch: string

beforeAll(async () => {
  echo = await startEchoServer()
  scratch = mkdtempSync(join(tmpdir(), 'orcad-stdio-bridge-'))
})

afterAll(() => {
  echo.server.close()
  rmSync(scratch, { recursive: true, force: true })
})

/** Exercise every byte value to expose accidental text conversion. */
const PAYLOAD = Buffer.from(Array.from({ length: 4096 }, (_, index) => index % 256))

async function roundTrip(
  channel: RemoteCommandChannel,
  mode: OrcadStdioBridgeMode
): Promise<Buffer> {
  const decoder = new OrcadStdioBridgeDecoder(mode)
  channel.pipe(decoder)
  const input = mode === 'base64' ? new OrcadStdioBridgeBase64Encoder() : new PassThrough()
  input.pipe(channel)
  input.write(PAYLOAD)
  const received: Buffer[] = []
  let length = 0
  await new Promise<void>((resolve, reject) => {
    decoder.on('error', reject)
    decoder.on('data', (chunk: Buffer) => {
      received.push(chunk)
      length += chunk.length
      if (length >= PAYLOAD.length) {
        resolve()
      }
    })
  })
  input.end()
  await new Promise((resolve) => channel.once('close', resolve))
  return Buffer.concat(received)
}

function posixHome(withRuntime: boolean): string {
  const home = mkdtempSync(join(scratch, 'home-'))
  if (withRuntime) {
    const bin = join(home, '.orca-remote', 'runtimes', 'node-abc', 'bin')
    mkdirSync(bin, { recursive: true })
    symlinkSync(process.execPath, join(bin, 'node'))
  }
  return home
}

describe.runIf(POSIX)('the POSIX stdio bridge command', () => {
  it('pipes every byte to orcad and back on the store’s pinned Node', async () => {
    const home = posixHome(true)
    const channel = spawnLocalBridgeChannel(
      '/bin/sh',
      ['-c', orcadPosixStdioBridgeCommand(echo.port)],
      {
        ...process.env,
        HOME: home
      }
    )
    expect((await roundTrip(channel, 'raw')).equals(PAYLOAD)).toBe(true)
  })
})

describe.runIf(POSIX && findSystemSsh())('the managed tunnel’s own SSH login', () => {
  let jumpHost: SshServer

  afterEach(() => {
    vi.unstubAllEnvs()
    jumpHost.close()
  })

  // Catches a second PIN or passphrase prompt per connection on Linux desktops, which export SSH_ASKPASS.
  it('asks for nothing when the bridge can reuse the command login', async () => {
    jumpHost = new SshServer(
      { hostKeys: [utils.generateKeyPairSync('ecdsa', { bits: 256 }).private] },
      (client) => {
        client.on('error', () => {})
        client.on('authentication', (ctx) =>
          ctx.method === 'publickey' ? ctx.accept() : ctx.reject(['publickey'])
        )
      }
    )
    await new Promise<void>((resolve) => jumpHost.listen(0, '127.0.0.1', resolve))
    const address = jumpHost.address()
    if (!address || typeof address === 'string') {
      throw new Error('jump host has no port')
    }
    const keyFile = join(scratch, 'jump-key')
    const encryptedKey = utils.generateKeyPairSync('ecdsa', {
      bits: 256,
      passphrase: 'key-passphrase',
      cipher: 'aes256-ctr',
      rounds: 1
    }).private
    writeFileSync(keyFile, encryptedKey, { mode: 0o600 })
    const configFile = join(scratch, 'ssh_config')
    writeFileSync(
      configFile,
      `Host jump
  HostName 127.0.0.1
  Port ${address.port}
  IdentityFile ${keyFile}
  StrictHostKeyChecking no
  UserKnownHostsFile /dev/null
Host *
  User dev
  IdentityFile none
  IdentityAgent none
`
    )
    const asked = join(scratch, 'asked')
    const askpass = join(scratch, 'askpass')
    writeFileSync(askpass, `#!/bin/sh\necho "$1" >> '${asked}'\nexit 1\n`, { mode: 0o700 })
    vi.stubEnv('SSH_ASKPASS', askpass)
    vi.stubEnv('SSH_ASKPASS_REQUIRE', 'force')

    const startTunnel = async (sharesLogin: boolean): Promise<void> => {
      const target: SshTarget = {
        id: 'box',
        label: 'box',
        source: 'manual',
        host: 'box.invalid',
        port: 22,
        username: 'dev',
        proxyCommand: `${findSystemSsh()} -F ${configFile} -W %h:%p jump`
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: starting a tunnel uses only the members below.
      const commandLogin = {
        getClient: () => null,
        usesSystemSshTransport: () => true,
        sharedLoginSocketPath: () => (sharesLogin ? join(scratch, 'control-socket') : null),
        getConnectGeneration: () => 1,
        getTarget: () => target,
        getSystemSshBuildArgsOptions: () => ({ configFile }),
        exec: () => Promise.reject(new Error('no command channel'))
      } as unknown as SshConnection
      const tunnel = await new OrcadManagedTunnelTransportProvider().start(commandLogin, {
        id: 'tunnel',
        connectionId: 'box',
        localHost: '127.0.0.1',
        localPort: 0,
        remoteHost: '127.0.0.1',
        remotePort: echo.port
      })
      await tunnel.close()
    }

    await startTunnel(true)
    expect(existsSync(asked)).toBe(false)
    // Without a shared login every bridge channel would ask, so the tunnel asks once instead.
    await startTunnel(false)
    expect(existsSync(asked)).toBe(true)
  })
})

describe.runIf(POSIX && findSystemSsh())('the managed tunnel after a shared login expires', () => {
  let host: SshServer
  const cleanups: (() => void)[] = []

  afterEach(() => {
    vi.unstubAllEnvs()
    for (const close of cleanups.splice(0).toReversed()) {
      close()
    }
    host.close()
  })

  async function connectToHost(
    answer: string | null,
    { rerouted = false, bridge = false }: { rerouted?: boolean; bridge?: boolean } = {}
  ) {
    let acceptsLogin = true
    const hostKey = utils.generateKeyPairSync('ecdsa', { bits: 256 })
    host = new SshServer({ hostKeys: [hostKey.private] }, (client) => {
      cleanups.push(() => client.end())
      client.on('error', () => {})
      client.on('authentication', (ctx) =>
        acceptsLogin && ctx.method === 'publickey' ? ctx.accept() : ctx.reject(['publickey'])
      )
      client.on('tcpip', (accept) => {
        const channel = accept()
        channel.pipe(channel)
      })
    })
    await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve))
    const address = host.address()
    if (!address || typeof address === 'string') {
      throw new Error('host has no port')
    }
    // The macOS temp directory can exceed OpenSSH's control socket limit.
    const dir = mkdtempSync('/tmp/orcad-login-')
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const identityFile = join(dir, 'key')
    writeFileSync(
      identityFile,
      utils.generateKeyPairSync('ecdsa', {
        bits: 256,
        passphrase: 'key-passphrase',
        cipher: 'aes256-ctr',
        rounds: 1
      }).private,
      { mode: 0o600 }
    )
    const configFile = join(dir, 'ssh_config')
    const knownHosts = join(dir, 'known_hosts')
    writeFileSync(knownHosts, `[127.0.0.1]:${address.port} ${hostKey.public}\n`)
    writeFileSync(
      configFile,
      `Host *\n  IdentityAgent none\n  StrictHostKeyChecking yes\n  UserKnownHostsFile "${knownHosts}"\n  GlobalKnownHostsFile none\n`
    )
    const asked = join(dir, 'asked')
    writeFileSync(asked, '')
    const askpass = join(dir, 'askpass')
    const reply = answer === null ? 'exit 1' : `echo '${answer}'`
    writeFileSync(askpass, `#!/bin/sh\necho asked >> '${asked}'\n${reply}\n`, { mode: 0o700 })
    vi.stubEnv('SSH_ASKPASS', askpass)
    vi.stubEnv('SSH_ASKPASS_REQUIRE', 'force')
    const target: SshTarget = {
      id: 'box',
      label: 'box',
      source: 'manual',
      host: '127.0.0.1',
      port: address.port,
      username: 'dev',
      identityFile
    }
    const home = posixHome(bridge)
    let generation = 1
    const loginSocket = join(dir, 'control-socket')
    const login = rerouted
      ? {
          configFile,
          sshPath: findSystemSsh(),
          loginSocket,
          hostKeyPolicy: {
            strict: true,
            knownHostsKey: 'test',
            refreshTrust: async () => undefined
          }
        }
      : { configFile }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: starting a tunnel uses only the members below.
    const conn = {
      getClient: () => null,
      usesSystemSshTransport: () => true,
      sharedLoginSocketPath: () => loginSocket,
      getConnectGeneration: () => generation,
      getTarget: () => target,
      getSystemSshBuildArgsOptions: () => login,
      exec: async (command: string) =>
        spawnLocalBridgeChannel('/bin/sh', ['-c', command], { ...process.env, HOME: home })
    } as unknown as SshConnection
    const provider = new OrcadManagedTunnelTransportProvider()
    const onUnexpectedClose = vi.fn()
    return {
      onUnexpectedClose,
      allowFreshLogin: (allowed: boolean) => {
        target.systemSshConnectionReuse = false
        acceptsLogin = allowed
      },
      start: () =>
        provider.start(conn, {
          onUnexpectedClose,
          id: 'tunnel',
          connectionId: 'box',
          localHost: '127.0.0.1',
          localPort: 0,
          remoteHost: '127.0.0.1',
          remotePort: echo.port
        }),
      reconnect: () => {
        generation += 1
      },
      prompts: () => readFileSync(asked, 'utf8').split('\n').length - 1
    }
  }

  function pingForward(port: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1')
      socket.on('error', reject)
      socket.once('data', (chunk: Buffer) => {
        resolve(chunk.toString())
        socket.destroy()
      })
      socket.once('close', () => resolve(''))
      socket.write('ping')
    })
  }

  it('keeps the managed forward available after a later standalone login fails', async () => {
    const { start, onUnexpectedClose, allowFreshLogin } = await connectToHost('key-passphrase', {
      rerouted: true
    })
    const tunnel = await start()
    try {
      // A silent failure during the startup probe belongs to the fallback, not the owner.
      expect(onUnexpectedClose).not.toHaveBeenCalled()
      allowFreshLogin(false)
      await expect(pingForward(tunnel.entry.localPort)).resolves.toBe('')
      expect(tunnel.lastChannelOpenFailure?.()).toBe('login-failed')
      allowFreshLogin(true)
      await expect(pingForward(tunnel.entry.localPort)).resolves.toBe('ping')
      expect(onUnexpectedClose).not.toHaveBeenCalled()
    } finally {
      await tunnel.close()
    }
  })

  it.each([false, true])(
    'recovers a silent private forward after login expiry (bridge %s)',
    async (bridge) => {
      const { start, prompts } = await connectToHost('key-passphrase', { rerouted: true, bridge })
      const tunnel = await start()
      try {
        expect(prompts()).toBe(bridge ? 0 : 1)
        await expect(pingForward(tunnel.entry.localPort)).resolves.toBe('ping')
        expect(prompts()).toBe(bridge ? 0 : 1)
      } finally {
        await tunnel.close()
      }
    }
  )

  // Catches a host with a passphrase or PIN key that no tunnel can reach.
  it('asks for the login once and connects', async () => {
    const { start, prompts } = await connectToHost('key-passphrase')
    const tunnel = await start()
    await tunnel.close()
    expect(prompts()).toBe(1)
    await expect(start()).rejects.toThrow(OrcadStdioBridgeUnavailableError)
    expect(prompts()).toBe(1)
  })

  it.each([false, true])(
    'does not ask after cancellation until reconnect (private %s)',
    async (rerouted) => {
      const { start, reconnect, prompts } = await connectToHost(null, { rerouted })
      await expect(start()).rejects.toThrow(OrcadStdioBridgeUnavailableError)
      await expect(start()).rejects.toThrow(OrcadStdioBridgeUnavailableError)
      expect(prompts()).toBe(1)
      reconnect()
      await expect(start()).rejects.toThrow(OrcadStdioBridgeUnavailableError)
      expect(prompts()).toBe(2)
    }
  )
})

describe.runIf(POSIX)('a bridge whose shared login ended', () => {
  /** As with ssh, each channel reuses the login behind the control socket or makes its own. */
  async function reconnect({
    answersPrompt = true,
    opensControlSocket = true,
    sharesElsewhere = false,
    usedBefore = true,
    waiting = 3
  } = {}) {
    const controlSocket = join(mkdtempSync(join(scratch, 'login-')), 'control-socket')
    let answers = true
    let prompts = 0
    let arrivals = 0
    let expectedArrivals = 0
    const ssh = async (): Promise<void> => {
      if (sharesElsewhere || existsSync(controlSocket)) {
        return
      }
      prompts += 1
      // A person answers long after every waiting connection has looked for the control socket.
      await vi.waitFor(() => expect(arrivals).toBeGreaterThanOrEqual(expectedArrivals))
      await new Promise((resolve) => setImmediate(resolve))
      if (!answers) {
        throw new Error('Permission denied')
      }
      if (opensControlSocket) {
        writeFileSync(controlSocket, '')
      }
    }
    const provider = new OrcadStdioBridgePortForwardProvider({
      resolveBridge: async () => ({ command: '', mode: 'raw', wrapCommand: false }),
      checkBridge: () =>
        ssh().then(
          () => 'running',
          () => 'unverifiable'
        ),
      openChannel: async () => {
        arrivals += 1
        await ssh()
        return spawnLocalBridgeChannel('/bin/sh', [
          '-c',
          `echo '${ORCAD_STDIO_BRIDGE_READY}'; exec cat`
        ])
      },
      controlSocketExists: async (path) => {
        const exists = await ORCAD_STDIO_BRIDGE_DEPENDENCIES.controlSocketExists(path)
        arrivals += 1
        return exists
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only this member before its faked dependencies.
    const conn = { sharedLoginSocketPath: () => controlSocket } as unknown as SshConnection
    const bridge = await provider.start(conn, {
      id: 'tunnel',
      connectionId: 'box',
      localHost: '127.0.0.1',
      localPort: 0,
      remoteHost: '127.0.0.1',
      remotePort: 1
    })
    const request = (): Promise<string> =>
      new Promise((resolve) => {
        let reply = ''
        const socket = connect(bridge.entry.localPort, '127.0.0.1')
        socket.on('error', () => {})
        socket.on('data', (chunk) => {
          reply += chunk.toString()
          socket.end()
        })
        socket.on('close', () => resolve(reply))
        socket.write('ping')
      })
    if (sharesElsewhere) {
      // The user's own terminal logged in at the watched path; Orca's commands use another one.
      writeFileSync(controlSocket, '')
    }
    if (usedBefore) {
      expect(await request()).toBe('ping')
    }
    rmSync(controlSocket, { force: true })
    answers = answersPrompt
    prompts = 0
    arrivals = 0
    expectedArrivals = Math.min(waiting, 8)
    const replies = await Promise.all(Array.from({ length: waiting }, request))
    await bridge.close()
    return { replies, prompts }
  }

  // Catches one PIN prompt per waiting connection after a wake or network change.
  it('logs in once for all waiting connections', async () => {
    const replies = ['ping', 'ping', 'ping']
    expect(await reconnect()).toEqual({ replies, prompts: 1 })
    expect(await reconnect({ usedBefore: false })).toEqual({ replies, prompts: 1 })
    // Where ssh cannot share a login, refusing them would cut the host off for good.
    expect(await reconnect({ opensControlSocket: false })).toEqual({ replies, prompts: 3 })
  })

  // Catches a host that stays cut off although its login works.
  it('serves them when the login works without the watched socket', async () => {
    expect(await reconnect({ sharesElsewhere: true })).toEqual({
      replies: ['ping', 'ping', 'ping'],
      prompts: 0
    })
  })

  it('refuses them without asking again when that login fails', async () => {
    // The bridge serves eight at a time, so the ninth is still queued when the login fails.
    expect(await reconnect({ answersPrompt: false, waiting: 9 })).toEqual({
      replies: Array.from({ length: 9 }, () => ''),
      prompts: 1
    })
  })
})

describe('the Windows host script’s stdio-bridge op', () => {
  it('frames every byte as base64 lines both ways', async () => {
    const script = join(scratch, 'orcad-host-script.js')
    writeFileSync(script, ORCAD_WINDOWS_HOST_SCRIPT)
    const channel = spawnLocalBridgeChannel(process.execPath, [
      script,
      'stdio-bridge',
      String(echo.port)
    ])
    expect((await roundTrip(channel, 'base64')).equals(PAYLOAD)).toBe(true)
  })
})

describe('managed bridge fallback', () => {
  const options = {
    id: 'tunnel',
    connectionId: 'box',
    localHost: '127.0.0.1' as const,
    localPort: 0,
    remoteHost: '127.0.0.1',
    remotePort: 1
  }
  function testChannel() {
    return Object.assign(new PassThrough({ autoDestroy: false }), {
      stdin: new PassThrough(),
      stderr: new PassThrough(),
      close: vi.fn()
    })
  }

  it('reports pre-ready EOF once before either socket closes', async () => {
    const channel = testChannel()
    const socket = new Socket()
    const failure = vi.fn(() => expect(socket.destroyed).toBe(false))
    const handler = createOrcadBridgeSocketHandler(
      options,
      async () => ({ channel, mode: 'raw' }),
      1,
      undefined,
      failure
    )
    try {
      const piping = once(channel, 'pipe')
      void handler.accept(socket)
      await piping
      const eof = once(channel, 'end')
      channel.end()
      await eof
      expect(failure).toHaveBeenCalledTimes(1)
      channel.emit('close')
      expect(failure).toHaveBeenCalledTimes(1)
    } finally {
      handler.dispose()
    }
  })

  it.each(['open', 'close'])(
    'returns only untouched queued sockets to direct on %s failure',
    async (failure) => {
      const first = new Socket()
      const queued = new Socket()
      const channel = testChannel()
      const start = Promise.withResolvers<{ channel: RemoteCommandChannel; mode: 'raw' }>()
      const open = vi.fn(() => start.promise)
      const failed = Promise.withResolvers<void>()
      const handler = createOrcadBridgeSocketHandler(options, open, 1, undefined, failed.resolve)
      try {
        const active = handler.accept(first)
        const pending = handler.accept(queued)
        if (failure === 'open') {
          start.reject(new Error('Unavailable'))
        } else {
          const piping = once(channel, 'pipe')
          start.resolve({ channel, mode: 'raw' })
          await piping
          channel.emit('close')
        }
        await failed.promise
        expect(open).toHaveBeenCalledTimes(1)
        expect(await active).toBe(true)
        expect(await pending).toBe(false)
        expect(first.destroyed).toBe(true)
        handler.dispose()
        expect(queued.destroyed).toBe(false)
      } finally {
        handler.dispose()
        queued.destroy()
      }
    }
  )

  it.each(['channel', 'restoration'])(
    'cancels a pending %s and discards a late result on fallback disposal',
    async (operation) => {
      const started = Promise.withResolvers<AbortSignal | undefined>()
      const opening = Promise.withResolvers<RemoteCommandChannel>()
      const channel = testChannel()
      const exec = vi.fn((_command: string, options: { signal?: AbortSignal }) => {
        started.resolve(options.signal)
        return opening.promise
      })
      const socketPath = operation === 'restoration' ? 'fixture' : null
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge uses only the synthetic exec and shared socket path.
      const conn = { sharedLoginSocketPath: () => socketPath, exec } as unknown as SshConnection
      const provider = new OrcadStdioBridgePortForwardProvider({
        ...ORCAD_STDIO_BRIDGE_DEPENDENCIES,
        controlSocketExists: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
        resolveBridge: async () => ({ command: 'test', mode: 'raw', wrapCommand: false }),
        checkBridge: vi
          .fn(ORCAD_STDIO_BRIDGE_DEPENDENCIES.checkBridge)
          .mockResolvedValueOnce('running')
      })
      const candidate = await provider.prepareFallback(conn, options)
      expect(candidate?.ready).toBe(true)
      const socket = new Socket()
      try {
        await candidate?.accept(socket)
        const signal = await started.promise
        candidate?.dispose()
        expect(signal?.aborted).toBe(true)
        expect(socket.destroyed).toBe(true)
        opening.resolve(channel)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(channel.close).toHaveBeenCalledTimes(1)
        expect(exec).toHaveBeenCalledTimes(1)
      } finally {
        candidate?.dispose()
        opening.resolve(channel)
        channel.emit('close')
      }
    }
  )

  it.each(['active', 'opening'])(
    'closes an %s destination check when its candidate is disposed',
    async (state) => {
      const channel = testChannel()
      const started = Promise.withResolvers<void>()
      const opening = Promise.withResolvers<RemoteCommandChannel>()
      const exec = vi.fn(async () => {
        started.resolve()
        return state === 'active' ? channel : opening.promise
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checker only needs exec and the shared socket path.
      const conn = { sharedLoginSocketPath: () => null, exec } as unknown as SshConnection
      const provider = new OrcadStdioBridgePortForwardProvider({
        ...ORCAD_STDIO_BRIDGE_DEPENDENCIES,
        resolveBridge: async () => ({ command: 'test', mode: 'raw', wrapCommand: false }),
        checkBridge: vi
          .fn(ORCAD_STDIO_BRIDGE_DEPENDENCIES.checkBridge)
          .mockResolvedValueOnce('refused')
      })
      const candidate = await provider.prepareFallback(conn, options)
      expect(candidate?.ready).toBe(false)
      try {
        const piping = state === 'active' ? once(channel, 'resume') : started.promise
        const result = candidate?.recheck()
        await piping
        candidate?.dispose()
        expect(await result).toBe(false)
        if (state === 'opening') {
          opening.resolve(channel)
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
        expect(channel.close).toHaveBeenCalledTimes(1)
        expect(await candidate?.recheck()).toBe(false)
        expect(exec).toHaveBeenCalledTimes(1)
      } finally {
        channel.emit('close')
        candidate?.dispose()
      }
    }
  )
})

describe('reading a bridge channel', () => {
  it('skips what a login profile prints before the sentinel, and keeps bytes after it', async () => {
    const decoder = new OrcadStdioBridgeDecoder('raw')
    const signals: string[] = []
    decoder.on('signal', (signal: string) => signals.push(signal))
    const out: Buffer[] = []
    decoder.on('data', (chunk: Buffer) => out.push(chunk))
    decoder.write(Buffer.from('Welcome to box\nORCA-STDIO-BRIDGE READY\n\x00\x01'))
    decoder.end(Buffer.from([0xff]))
    await new Promise((resolve) => decoder.on('end', resolve))
    expect(signals).toEqual(['ready'])
    expect(Buffer.concat(out)).toEqual(Buffer.from([0, 1, 0xff]))
  })

  it('decodes base64 lines a PowerShell host rewrote with CRLF', async () => {
    const decoder = new OrcadStdioBridgeDecoder('base64')
    const out: Buffer[] = []
    decoder.on('data', (chunk: Buffer) => out.push(chunk))
    decoder.end(Buffer.from('ORCA-STDIO-BRIDGE READY\r\nAAE=\r\n\r\n/w==\r\n'))
    await new Promise((resolve) => decoder.on('end', resolve))
    expect(Buffer.concat(out)).toEqual(Buffer.from([0, 1, 0xff]))
  })
})
