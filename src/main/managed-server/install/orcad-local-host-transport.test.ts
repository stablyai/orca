import { createHash } from 'node:crypto'
import {
  close,
  createReadStream,
  open,
  read,
  type createReadStream as CreateReadStream
} from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { orcadStandaloneExecutable } from '../../../shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { isLocalOrcadHostTarget } from './orcad-host-transport'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import { installOrcadBundle } from './orcad-remote-install'
import {
  ensureRemoteOrcadNodeRuntime,
  probeRemoteNodeRuntimeCommand,
  remoteNodeRuntimeDir
} from './orcad-remote-node-runtime'

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<{ createReadStream: typeof CreateReadStream }>()
  return { ...fs, createReadStream: vi.fn(fs.createReadStream) }
})
const { createReadStream: realCreateReadStream } = await vi.importActual<{
  createReadStream: typeof CreateReadStream
}>('node:fs')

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

describe.skipIf(process.platform === 'win32')('createLocalOrcadHostTransport', () => {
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
    await symlink('bin/tool', join(srcDir, 'tool'))
    await transport.uploadDirectory(srcDir, dstDir, { signal: new AbortController().signal })

    const copiedStat = await stat(join(dstDir, 'bin', 'tool'))
    expect(copiedStat.mode & 0o777).toBe(0o755)
    expect(await readlink(join(dstDir, 'tool'))).toBe('bin/tool')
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
    ).rejects.toThrow('ORCA_NODE_RUNTIME_HASH_MISMATCH')
    await expect(
      stat(remoteNodeRuntimeDir(host, slotDir, 'linux-x64-glibc', badSha))
    ).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('releases the runtime-store lock and stage after aborting a running bundled Node self-test', async () => {
    const root = await makeTempDir('orca-node-promotion-abort-')
    const controller = new AbortController()
    const host = getRemoteHostPlatform('linux-x64')
    const slotDir = join(root, '.orca-remote', 'orcad-0.1.0+111111111111')
    const bundledNode = join(root, 'bundled-node')
    const entered = join(root, 'self-test-entered')
    const script = `#!/bin/sh\nprintf started > ${quotePosixShell(entered)}\nexec sleep 30\n`
    await writeFile(bundledNode, script)
    const promoting = ensureRemoteOrcadNodeRuntime({
      conn: createLocalOrcadHostTransport({ signal: controller.signal }),
      host,
      slotDir,
      target: 'linux-x64-glibc',
      archivePath: () => Promise.reject(new Error('should not download upstream Node')),
      bundledNodeExecutablePath: bundledNode,
      expectedNodeSha256: createHash('sha256').update(script).digest('hex'),
      expectedNodeVersion: '24.99.1'
    })
    const rejected = expect(promoting).rejects.toMatchObject({ name: 'AbortError' })
    const storeDir = join(root, '.orca-remote', 'runtimes')
    try {
      await vi.waitFor(async () => expect(await readFile(entered, 'utf8')).toBe('started'))
      expect(await readdir(storeDir)).toContain('.store-lock')
    } finally {
      controller.abort()
      await rejected
    }
    expect(await readdir(storeDir)).toEqual([])
  })

  it('holds the install lock until an interrupted file copy closes and can then retry', async () => {
    const root = await makeTempDir('orca-local-install-abort-')
    const source = join(root, 'source')
    const slot = join(root, '.orca-remote', 'orcad-0.1.0+111111111111')
    const target = 'linux-x64-glibc'
    await mkdir(source)
    // A standalone fixture avoids the unrelated Node archive acquisition path.
    await writeFile(join(source, orcadStandaloneExecutable(target)), 'fixture', { mode: 0o755 })
    const marker = join(slot, '.install-complete')
    const lock = join(slot, RELAY_INSTALL_LOCK_NAME)
    await mkdir(slot, { recursive: true })
    await writeFile(marker, '') // Stale marker for the incomplete slot.

    const controller = new AbortController()
    const options = {
      conn: createLocalOrcadHostTransport({ signal: controller.signal }),
      host: getRemoteHostPlatform('linux-x64'),
      localOrcadDir: source,
      target,
      nodeRuntimeArchive: () => Promise.reject(new Error('unexpected Node archive request')),
      requiredArtifacts: ['.version', orcadStandaloneExecutable(target)],
      skipExecutableChmod: true
    } as const
    const version = '0.1.0+111111111111'
    const blocked = Promise.withResolvers<() => void>()
    vi.mocked(createReadStream).mockImplementationOnce((path) =>
      realCreateReadStream(path, {
        fs: {
          open,
          close,
          read(fd, buffer, offset, length, position, callback) {
            blocked.resolve(() => read(fd, buffer, offset, length, position, callback))
          }
        }
      })
    )
    const install = installOrcadBundle(options, version, slot)
    const release = await Promise.race([
      blocked.promise,
      install.then(() => {
        throw new Error('Install completed without joining the file copy')
      })
    ])
    const rejection = expect(install).rejects.toMatchObject({ name: 'AbortError' })
    try {
      controller.abort()
      await expect(lstat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await stat(lock)).isDirectory()).toBe(true)
    } finally {
      release()
      await rejection
    }
    await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(lstat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

    const retry = { ...options, conn: createLocalOrcadHostTransport() }
    await expect(
      installOrcadBundle({ ...retry, requiredArtifacts: ['missing.js'] }, version, slot)
    ).rejects.toThrow('missing required artifacts')
    await expect(lstat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(installOrcadBundle(retry, version, slot)).resolves.toBe('uploaded')
    expect(await readFile(join(slot, orcadStandaloneExecutable(target)), 'utf8')).toBe('fixture')
    expect((await stat(marker)).isFile()).toBe(true)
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

  it('terminates a descendant that ignores TERM and closes its inherited pipes', async () => {
    const root = await makeTempDir('orca-local-group-')
    const transport = createLocalOrcadHostTransport()
    const ready = join(root, 'ready')
    const script = `process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setTimeout(() => {}, 8000)`
    const channel = await transport.exec(
      `${quotePosixShell(process.execPath)} -e ${quotePosixShell(script)} </dev/null >/dev/null 2>&1 & wait`
    )
    const closed = new Promise<void>((resolve) => channel.once('close', () => resolve()))
    let childPid: number
    try {
      childPid = await vi.waitFor(async () => Number(await readFile(ready, 'utf8')))
    } finally {
      channel.close()
      await closed
    }
    // A Linux container's init may keep an exited orphan as a zombie.
    await vi.waitFor(async () =>
      expect(await execCommand(transport, `ps -o stat= -p ${childPid} || true`)).toMatch(
        /^\s*(?:Z\S*)?\s*$/
      )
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
