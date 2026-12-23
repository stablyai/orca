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
  'ends the ssh -W hop of a proxy script but not a helper the script started',
  async () => {
    const ssh = findSystemSsh()!
    const dir = await mkdtemp(join(tmpdir(), 'orca-ssh-proxy-'))
    // Never answers the ssh hop, so nothing but the sweep can end it.
    const server = createServer()
    const sockets: Socket[] = []
    const connected = Promise.withResolvers<{ hop: Socket; helper: Socket }>()
    const byGreeting = new Map<string, Socket>()
    server.on('connection', (socket) => {
      sockets.push(socket)
      socket.on('error', () => {})
      socket.once('data', (greeting) => {
        byGreeting.set(greeting.toString().startsWith('SSH-') ? 'hop' : 'helper', socket)
        const hop = byGreeting.get('hop')
        const helper = byGreeting.get('helper')
        if (hop && helper) {
          connected.resolve({ hop, helper })
        }
      })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    const port = typeof address === 'object' ? address?.port : undefined
    const helperScript = join(dir, 'helper.cjs')
    const proxyScript = join(dir, 'proxy.cmd')
    await writeFile(
      helperScript,
      `const s = require('node:net').connect(${port}, '127.0.0.1', () => s.write('helper'))\ns.pipe(s)\n`
    )
    await writeFile(
      proxyScript,
      [
        '@echo off',
        `start "" /b "${process.execPath}" "${helperScript}" <nul >nul 2>&1`,
        `"${ssh}" -F none -o BatchMode=yes -W target:22 -p ${port} 127.0.0.1`
      ].join('\r\n')
    )
    const proc = spawn(ssh, ['-F', 'none', '-o', `ProxyCommand=${proxyScript}`, 'target'], {
      stdio: 'ignore',
      windowsHide: true
    })
    try {
      const { hop, helper } = await connected.promise
      // Not once(): it rejects on the reset that ending the hop causes.
      const hopClosed = new Promise((resolve) => hop.once('close', resolve))

      terminateSystemSsh(proc)
      await Promise.all(pendingSystemSshProxySweeps())
      await hopClosed

      helper.write('still running')
      const [echo] = await once(helper, 'data')
      expect(String(echo)).toBe('still running')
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
