import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LSOF_NONBLOCKING_ARGS } from '../../shared/process-observation/lsof-nonblocking-args'
import * as workers from '../worker-threads/worker-thread-entry-path'
import { createDarwinListenerVerifier } from './darwin-listener-verify'
import { isCompletedTargetedListenerLsof } from './darwin-lsof-completion'
import { scanPlatformListeningPorts } from './local-workspace-platform-port-scanner'
import * as portScanCommandClient from './port-scan-command-client'
import { runPortScanCommandInProcess } from './port-scan-command-execution'
import { probeWorkspacePortPage } from './workspace-port-page-probe'
import * as listenerVerify from './workspace-port-listener-verify'

const TINY_ICO = Buffer.from([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 24, 0, 48, 0, 0, 0, 22, 0, 0, 0])
const ALT_ICO = Buffer.from([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 24, 0, 48, 0, 0, 0, 22, 0, 0, 1])
const SUPPORTS_FAST_VERIFY = process.platform === 'linux' || process.platform === 'darwin'

function boundPort(server: http.Server): number {
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP listening address')
  }
  return address.port
}

async function scanOwnSocketId(port: number): Promise<string | undefined> {
  const scan = await scanPlatformListeningPorts({ requireMetadata: true })
  return scan.ports.find((row) => row.port === port && row.pid === process.pid)?.socketId
}

describe('probeWorkspacePortPage listener verification', () => {
  const servers: http.Server[] = []

  beforeAll(async () => {
    if ('Bun' in globalThis) {
      return
    }
    // Node needs the worker's built entry when running tests from source.
    const dir = await mkdtemp(join(tmpdir(), 'orca-port-probe-'))
    const entry = join(__dirname, '../network/page-metadata/page-metadata-worker-entry.ts')
    await build({ entryPoints: [entry], outdir: dir, bundle: true, platform: 'node' })
    const layout = workers.currentWorkerEntryLayout(dir)
    const worker = vi.spyOn(workers, 'currentWorkerEntryLayout').mockReturnValue(layout)
    return async () => {
      worker.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
  })

  let runPortScanSpy: { mockRestore: () => void } | undefined

  beforeEach(() => {
    // Unit tests run without a built worker bundle; execute real lsof in-process on macOS CI without tight deadline flake.
    if (process.platform === 'darwin') {
      runPortScanSpy = vi
        .spyOn(portScanCommandClient, 'runPortScanCommand')
        .mockImplementation((command, args, darwinOperation, linuxSocketInodes) =>
          runPortScanCommandInProcess(command, args, darwinOperation, linuxSocketInodes)
        )
    }
  })

  afterEach(async () => {
    runPortScanSpy?.mockRestore()
    runPortScanSpy = undefined
    await Promise.all(
      servers.splice(0).map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve())
          })
      )
    )
  })

  it.runIf(SUPPORTS_FAST_VERIFY)(
    'verifies a Connection: close listener in place using the real scanner socketId',
    async () => {
      const server = http.createServer((req, res) => {
        res.setHeader('Connection', 'close')
        if (req.url === '/favicon.ico') {
          res.writeHead(200, { 'Content-Type': 'image/x-icon' })
          res.end(TINY_ICO)
          return
        }
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(
          '<html><head><title>Close App</title><link rel="icon" href="/favicon.ico"></head></html>'
        )
      })
      servers.push(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const port = boundPort(server)
      const socketId = await scanOwnSocketId(port)
      expect(socketId).toBeDefined()

      const verified = await probeWorkspacePortPage({
        host: '127.0.0.1',
        port,
        protocol: 'http',
        expectedPid: process.pid,
        expectedSocketId: socketId
      })
      expect(verified).toEqual({
        kind: 'page',
        title: 'Close App',
        faviconDataUrl: `data:image/x-icon;base64,${TINY_ICO.toString('base64')}`
      })

      const unverified = await probeWorkspacePortPage({
        host: '127.0.0.1',
        port,
        protocol: 'http'
      })
      expect(unverified).toEqual({
        kind: 'page',
        title: 'Close App',
        faviconDataUrl: `data:image/x-icon;base64,${TINY_ICO.toString('base64')}`,
        verifyListener: true
      })
    }
  )

  it.runIf(SUPPORTS_FAST_VERIFY)(
    'keeps verifyListener when another server replaces the port before the icon fetch',
    async () => {
      let port = 0
      let replacementIconHits = 0
      const replacement = http.createServer((req, res) => {
        res.setHeader('Connection', 'close')
        if (req.url === '/favicon.ico') {
          replacementIconHits += 1
          res.writeHead(200, { 'Content-Type': 'image/x-icon' })
          res.end(TINY_ICO)
          return
        }
        res.writeHead(404)
        res.end()
      })
      servers.push(replacement)

      const original = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html', Connection: 'close' })
        res.write(
          '<html><head><title>Original Server</title><link rel="icon" href="/favicon.ico"></head>'
        )
        // Release the listening socket before finishing the HTML body so replacement binds deterministically.
        original.close()
        replacement.listen(port, '127.0.0.1', () => {
          res.end('</html>')
        })
      })
      servers.push(original)

      await new Promise<void>((resolve) => original.listen(0, '127.0.0.1', resolve))
      port = boundPort(original)
      const originalSocketId = await scanOwnSocketId(port)
      expect(originalSocketId).toBeDefined()

      const result = await probeWorkspacePortPage({
        host: '127.0.0.1',
        port,
        protocol: 'http',
        expectedPid: process.pid,
        expectedSocketId: originalSocketId
      })

      expect(replacementIconHits).toBe(1)
      expect(result).toEqual({
        kind: 'page',
        title: 'Original Server',
        faviconDataUrl: `data:image/x-icon;base64,${TINY_ICO.toString('base64')}`,
        verifyListener: true
      })
    }
  )

  it.runIf(SUPPORTS_FAST_VERIFY)(
    'skips repeated listener verification while metadata is unchanged and re-verifies on change',
    async () => {
      let title = 'Close App'
      let icon = TINY_ICO
      let servePage = true
      const server = http.createServer((req, res) => {
        res.setHeader('Connection', 'close')
        if (!servePage) {
          res.writeHead(404)
          res.end()
          return
        }
        if (req.url === '/favicon.ico') {
          res.writeHead(200, { 'Content-Type': 'image/x-icon' })
          res.end(icon)
          return
        }
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(
          `<html><head><title>${title}</title><link rel="icon" href="/favicon.ico"></head></html>`
        )
      })
      servers.push(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const port = boundPort(server)
      const socketId = await scanOwnSocketId(port)
      expect(socketId).toBeDefined()

      const verifySpy = vi.spyOn(listenerVerify, 'verifyPortListenerIdentity')
      try {
        const request = {
          host: '127.0.0.1',
          port,
          protocol: 'http' as const,
          expectedPid: process.pid,
          expectedSocketId: socketId
        }
        for (let i = 0; i < 5; i++) {
          expect(await probeWorkspacePortPage(request)).toEqual({
            kind: 'page',
            title: 'Close App',
            faviconDataUrl: `data:image/x-icon;base64,${TINY_ICO.toString('base64')}`
          })
        }
        expect(verifySpy).toHaveBeenCalledTimes(1)

        title = 'Updated App'
        for (let i = 0; i < 2; i++) {
          expect(await probeWorkspacePortPage(request)).toEqual({
            kind: 'page',
            title: 'Updated App',
            faviconDataUrl: `data:image/x-icon;base64,${TINY_ICO.toString('base64')}`
          })
        }
        expect(verifySpy).toHaveBeenCalledTimes(2)

        icon = ALT_ICO
        expect(await probeWorkspacePortPage(request)).toEqual({
          kind: 'page',
          title: 'Updated App',
          faviconDataUrl: `data:image/x-icon;base64,${ALT_ICO.toString('base64')}`
        })
        expect(verifySpy).toHaveBeenCalledTimes(3)

        expect(
          await probeWorkspacePortPage({
            ...request,
            expectedSocketId: `${socketId}999`
          })
        ).toEqual({
          kind: 'page',
          title: 'Updated App',
          faviconDataUrl: `data:image/x-icon;base64,${ALT_ICO.toString('base64')}`,
          verifyListener: true
        })
        expect(verifySpy).toHaveBeenCalledTimes(4)

        servePage = false
        expect(await probeWorkspacePortPage(request)).toEqual({ kind: 'not-page' })
        servePage = true
        expect(await probeWorkspacePortPage(request)).toEqual({
          kind: 'page',
          title: 'Updated App',
          faviconDataUrl: `data:image/x-icon;base64,${ALT_ICO.toString('base64')}`
        })
        expect(verifySpy).toHaveBeenCalledTimes(5)
      } finally {
        verifySpy.mockRestore()
      }
    }
  )

  it.runIf(SUPPORTS_FAST_VERIFY)(
    'invalidates cached verification when a replacement listener serves changed metadata',
    async () => {
      const original = http.createServer((req, res) => {
        res.setHeader('Connection', 'close')
        if (req.url === '/favicon.ico') {
          res.writeHead(200, { 'Content-Type': 'image/x-icon' })
          res.end(TINY_ICO)
          return
        }
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(
          '<html><head><title>Original App</title><link rel="icon" href="/favicon.ico"></head></html>'
        )
      })
      servers.push(original)
      await new Promise<void>((resolve) => original.listen(0, '127.0.0.1', resolve))
      const port = boundPort(original)
      const originalSocketId = await scanOwnSocketId(port)
      expect(originalSocketId).toBeDefined()

      const staleRequest = {
        host: '127.0.0.1',
        port,
        protocol: 'http' as const,
        expectedPid: process.pid,
        expectedSocketId: originalSocketId
      }
      expect(await probeWorkspacePortPage(staleRequest)).toEqual({
        kind: 'page',
        title: 'Original App',
        faviconDataUrl: `data:image/x-icon;base64,${TINY_ICO.toString('base64')}`
      })

      // Spawn the replacement in a separate process so its PID always differs even if a socket id is reused.
      const replacementScript = `
        const http = require('node:http');
        const ico = Buffer.from(${JSON.stringify(TINY_ICO.toString('base64'))}, 'base64');
        let pageRequests = 0;
        const server = http.createServer((req, res) => {
          res.setHeader('Connection', 'close');
          if (req.url === '/favicon.ico') {
            res.writeHead(200, { 'Content-Type': 'image/x-icon' });
            res.end(ico);
            return;
          }
          pageRequests += 1;
          const title = pageRequests === 1 ? 'Replacement App' : 'Original App';
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html><head><title>' + title + '</title><link rel="icon" href="/favicon.ico"></head></html>');
        });
        process.stdin.once('data', () => {
          server.listen(${port}, '127.0.0.1', () => process.stdout.write('LISTENING\\n'));
        });
        process.stdout.write('READY\\n');
      `
      const replacement = spawn(process.execPath, ['-e', replacementScript], {
        stdio: ['pipe', 'pipe', 'pipe']
      })
      try {
        let stdout = ''
        let stderr = ''
        const waitForLine = (marker: string): Promise<void> =>
          new Promise<void>((resolve, reject) => {
            if (stdout.includes(marker)) {
              resolve()
              return
            }
            const onStdout = (): void => {
              if (stdout.includes(marker)) {
                cleanup()
                resolve()
              }
            }
            const onExit = (code: number | null): void => {
              cleanup()
              reject(new Error(`Replacement server exited (${code}): ${stderr}`))
            }
            const cleanup = (): void => {
              replacement.stdout.off('data', onStdout)
              replacement.off('exit', onExit)
            }
            replacement.stdout.on('data', onStdout)
            replacement.once('exit', onExit)
          })
        replacement.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8')
        })
        replacement.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8')
        })

        await waitForLine('READY\n')
        await new Promise<void>((resolve) => original.close(() => resolve()))
        replacement.stdin.write('go\n')
        await waitForLine('LISTENING\n')

        expect(await probeWorkspacePortPage(staleRequest)).toEqual({
          kind: 'page',
          title: 'Replacement App',
          faviconDataUrl: `data:image/x-icon;base64,${TINY_ICO.toString('base64')}`,
          verifyListener: true
        })

        // Failed verification must evict the prior digest so reverting metadata still requires verification.
        expect(await probeWorkspacePortPage(staleRequest)).toEqual({
          kind: 'page',
          title: 'Original App',
          faviconDataUrl: `data:image/x-icon;base64,${TINY_ICO.toString('base64')}`,
          verifyListener: true
        })
      } finally {
        replacement.kill()
        if (replacement.exitCode === null && replacement.signalCode === null) {
          await new Promise<void>((resolve) => replacement.once('exit', () => resolve()))
        }
      }
    }
  )
})

describe('createDarwinListenerVerifier', () => {
  it('coalesces pending callers without joining an in-flight lsof and chunks >32 PIDs', async () => {
    const calls: number[][] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const verifier = createDarwinListenerVerifier(async (pids) => {
      calls.push([...pids])
      if (calls.length === 1) {
        await firstGate
      }
      const stdout = pids
        .filter((pid) => pid !== 200)
        .map((pid) => `p${pid}\ncnode\nf19\nd0x${pid}\nn127.0.0.1:${3000 + pid}\n`)
        .join('')
      return { stdout }
    })

    const first = verifier.verify(3001, 1, '0x1')
    const second = verifier.verify(3002, 2, '0x2')
    const vanished = verifier.verify(3200, 200, '0x200')
    const abortedController = new AbortController()
    const aborted = verifier.verify(3003, 3, '0x3', abortedController.signal)
    abortedController.abort()

    releaseFirst()
    expect(await Promise.all([first, second, vanished, aborted])).toEqual([
      true,
      true,
      false,
      false
    ])
    expect(calls).toEqual([[1], [2, 200]])

    calls.length = 0
    const burst = await Promise.all(
      Array.from({ length: 35 }, (_, i) => {
        const pid = 10 + i
        return verifier.verify(3000 + pid, pid, `0x${pid}`)
      })
    )
    expect(burst.every(Boolean)).toBe(true)
    expect(calls.map((c) => c.length)).toEqual([1, 32, 2])
  })

  it('falls back to false when lsof fails', async () => {
    const verifier = createDarwinListenerVerifier(async () => {
      throw new Error('lock contended')
    })
    expect(await verifier.verify(3000, 42, '0x42')).toBe(false)
  })
})

describe('isCompletedTargetedListenerLsof', () => {
  const args = [
    '-O',
    ...LSOF_NONBLOCKING_ARGS,
    '-nP',
    '-a',
    '-p',
    '100,200',
    '-iTCP',
    '-sTCP:LISTEN',
    '-F',
    'pcnd'
  ]

  it('accepts surviving requested PID records and rejects unexpected or truncated output', () => {
    const surviving = 'p100\ncnode\nf19\nd0x1234\nn127.0.0.1:3000\n'
    expect(isCompletedTargetedListenerLsof('/usr/sbin/lsof', args, surviving)).toBe(true)
    expect(isCompletedTargetedListenerLsof('/usr/sbin/lsof', args, surviving.slice(0, -1))).toBe(
      false
    )
    expect(
      isCompletedTargetedListenerLsof(
        '/usr/sbin/lsof',
        args,
        'p999\ncnode\nf19\nd0x1234\nn127.0.0.1:3000\n'
      )
    ).toBe(false)
  })
})
