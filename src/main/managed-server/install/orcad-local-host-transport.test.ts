import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { isLocalOrcadHostTarget } from './orcad-host-transport'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import {
  ensureRemoteOrcadNodeRuntime,
  probeRemoteNodeRuntimeCommand,
  remoteNodeRuntimeDir
} from './orcad-remote-node-runtime'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe('createLocalOrcadHostTransport', () => {
  it('executes commands, applies command fences, and copies files with executable modes', async () => {
    const root = await makeTempDir('orca-local-transport-')
    const transport = createLocalOrcadHostTransport({
      target: { kind: 'local', id: 'local-test', label: 'local-test' }
    })
    expect(isLocalOrcadHostTarget(transport.getTarget())).toBe(true)

    const out = await execCommand(transport, 'printf "hello-local"')
    expect(out).toBe('hello-local')

    const fenced = transport.withCommandFence?.('false || exit 77;')
    expect(fenced).toBeDefined()
    await expect(execCommand(fenced!, 'printf "should-not-run"')).rejects.toThrow(
      /failed \(exit 77\)/
    )

    const writtenPath = join(root, 'nested', 'marker.txt')
    await transport.writeFile(writtenPath, 'marker-content')
    expect(await readFile(writtenPath, 'utf8')).toBe('marker-content')

    const srcDir = join(root, 'src-slot')
    const dstDir = join(root, 'dst-slot')
    await mkdir(join(srcDir, 'bin'), { recursive: true })
    await writeFile(join(srcDir, 'bin', 'tool'), '#!/bin/sh\necho ok\n')
    await chmod(join(srcDir, 'bin', 'tool'), 0o755)
    await transport.uploadDirectory(srcDir, dstDir)

    const copiedStat = await stat(join(dstDir, 'bin', 'tool'))
    expect(copiedStat.mode & 0o111).not.toBe(0)
  })

  it('promotes a cross-version bundled Node binary under the store lock and rejects hash mismatches', async () => {
    const root = await makeTempDir('orca-bundled-node-')
    const transport = createLocalOrcadHostTransport()
    const host = getRemoteHostPlatform('linux-x64')
    const slotDir = join(root, '.orca-remote', 'orcad-0.1.0+111111111111')
    const fakeVersion = '24.99.1'
    const bundledNode = join(root, 'bundled-node')
    const script = `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "v${fakeVersion}"; exit 0; fi\nexit 1\n`
    await writeFile(bundledNode, script)
    await chmod(bundledNode, 0o755)
    const expectedSha256 = createHash('sha256').update(script).digest('hex')

    const promoted = await ensureRemoteOrcadNodeRuntime({
      conn: transport,
      host,
      slotDir,
      target: 'linux-x64-glibc',
      archivePath: () => Promise.reject(new Error('should not download upstream Node')),
      bundledNodeExecutablePath: bundledNode,
      expectedNodeSha256: expectedSha256,
      expectedNodeVersion: fakeVersion
    })
    expect(promoted.transfer).toBe('uploaded')

    const runtimeDir = remoteNodeRuntimeDir(host, slotDir, 'linux-x64-glibc', expectedSha256)
    const probe = await execCommand(
      transport,
      probeRemoteNodeRuntimeCommand(host, runtimeDir, 'linux-x64-glibc', expectedSha256)
    )
    expect(probe.trim()).toBe('ORCA_NODE_RUNTIME_READY')

    // Second call reuses the cached verified runtime without re-promoting.
    const cached = await ensureRemoteOrcadNodeRuntime({
      conn: transport,
      host,
      slotDir,
      target: 'linux-x64-glibc',
      archivePath: () => Promise.reject(new Error('should not download upstream Node')),
      bundledNodeExecutablePath: bundledNode,
      expectedNodeSha256: expectedSha256,
      expectedNodeVersion: fakeVersion
    })
    expect(cached.transfer).toBe('cached')

    // Mismatched expected SHA-256 fails closed.
    const badSha = 'f'.repeat(64)
    await expect(
      ensureRemoteOrcadNodeRuntime({
        conn: transport,
        host,
        slotDir,
        target: 'linux-x64-glibc',
        archivePath: () => Promise.reject(new Error('should not download upstream Node')),
        bundledNodeExecutablePath: bundledNode,
        expectedNodeSha256: badSha,
        expectedNodeVersion: fakeVersion
      })
    ).rejects.toThrow()
  })

  it('closes and terminates the spawned local child when transport signal aborts', async () => {
    const controller = new AbortController()
    const transport = createLocalOrcadHostTransport({ signal: controller.signal })
    const channel = await transport.exec('sleep 30')
    let exited = false
    channel.once('exit', () => {
      exited = true
    })
    const errorPromise = new Promise<Error>((resolve) => channel.once('error', resolve))
    controller.abort()
    const error = await errorPromise
    expect(error.name).toBe('AbortError')
    await new Promise<void>((resolve) => {
      if (exited) {
        resolve()
        return
      }
      channel.once('exit', () => resolve())
    })
    expect(exited).toBe(true)
  })

  it('terminates descendant processes in the spawned process group on channel close', async () => {
    const transport = createLocalOrcadHostTransport()
    const channel = await transport.exec('sleep 30 & echo $!; wait')
    const childPid = await new Promise<number>((resolve, reject) => {
      let buf = ''
      channel.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        const line = buf.split('\n')[0]?.trim()
        if (line && /^\d+$/.test(line)) {
          resolve(Number(line))
        }
      })
      channel.once('error', reject)
    })
    const closed = new Promise<void>((resolve) => channel.once('close', () => resolve()))
    channel.close()
    await closed
    const alive = (): boolean => {
      try {
        process.kill(childPid, 0)
        return true
      } catch (error) {
        if (
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 'ESRCH'
        ) {
          return false
        }
        throw error
      }
    }
    await vi.waitFor(
      () => {
        expect(alive()).toBe(false)
      },
      { timeout: 3_000 }
    )
  })

  it('cancels a running command when its per-command execOptions.signal aborts after spawn', async () => {
    const transport = createLocalOrcadHostTransport()
    const commandAbort = new AbortController()
    const channel = await transport.exec('sleep 30', { signal: commandAbort.signal })
    const closed = new Promise<void>((resolve) => {
      channel.once('close', () => resolve())
      channel.once('error', () => resolve())
    })
    commandAbort.abort()
    await expect(closed).resolves.toBeUndefined()
  })
})
