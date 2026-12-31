import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { findSystemSsh } from './system-ssh-binary'
import { pendingSystemSshProxySweeps, terminateSystemSsh } from './system-ssh-termination'

it.skipIf(process.platform !== 'win32')(
  'ends the proxy of a jump hop but not an ssh tunnel that proxy started',
  async () => {
    const ssh = findSystemSsh()!
    const dir = await mkdtemp(join(tmpdir(), 'orca-ssh-proxy-'))
    // Never answers the proxy, so nothing but the sweep can end it.
    const server = createServer()
    const sockets: Socket[] = []
    const connected = Promise.withResolvers<{ proxy: Socket; tunnel: Socket }>()
    const byGreeting = new Map<string, Socket>()
    server.on('connection', (socket) => {
      sockets.push(socket)
      socket.on('error', () => {})
      socket.once('data', (greeting) => {
        byGreeting.set(greeting.toString().startsWith('SSH-') ? 'tunnel' : 'proxy', socket)
        const proxy = byGreeting.get('proxy')
        const tunnel = byGreeting.get('tunnel')
        if (proxy && tunnel) {
          connected.resolve({ proxy, tunnel })
        }
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    const port = typeof address === 'object' ? address?.port : undefined
    const proxyScript = join(dir, 'proxy.cjs')
    const config = join(dir, 'config')
    const tunnelArgs = ['-F', 'none', '-o', 'BatchMode=yes', '-N', '-p', `${port}`, '127.0.0.1']
    await writeFile(
      proxyScript,
      [
        `require('node:child_process').spawn(${JSON.stringify(ssh)}, ${JSON.stringify(tunnelArgs)}, { detached: true, stdio: 'ignore', windowsHide: true })`,
        `const s = require('node:net').connect(${port}, '127.0.0.1', () => s.write('proxy'))`
      ].join('\n')
    )
    await writeFile(
      config,
      [
        'Host target',
        '  ProxyJump hop',
        'Host hop',
        `  ProxyCommand "${process.execPath}" "${proxyScript}"`
      ].join('\n')
    )
    const proc = spawn(ssh, ['-F', config, 'target'], { stdio: 'ignore', windowsHide: true })
    try {
      const { proxy, tunnel } = await connected.promise
      // Not once(): it rejects on the reset that ending the proxy causes.
      const proxyClosed = new Promise((resolve) => proxy.once('close', resolve))

      terminateSystemSsh(proc)
      await Promise.all(pendingSystemSshProxySweeps())
      await proxyClosed

      const reply = once(tunnel, 'data')
      tunnel.write('SSH-2.0-test\r\n')
      expect((await reply)[0].length).toBeGreaterThan(0)
    } finally {
      proc.kill()
      for (const socket of sockets) {
        socket.destroy()
      }
      server.close()
      await rm(dir, { recursive: true, force: true, maxRetries: 10 })
    }
  }
)
