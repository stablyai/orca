import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  close,
  createReadStream,
  open,
  read,
  type createReadStream as CreateReadStream
} from 'node:fs'
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pinnedNodeRuntimeAsset } from '#shared/node-runtime/node-runtime-pin'
import { RELAY_INSTALL_LOCK_NAME } from '#shared/remote-runtime/relay/relay-install-lock-name'
import { orcadStandaloneExecutable } from '#shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { createLocalOrcadHostTransport } from './orcad-local-host-transport'
import { fenceLocalInstall } from './orcad-local-install'
import { installOrcadBundle } from './orcad-remote-install'
import { acquireInstallLock } from './install-lock/remote-install-lock'
import { gcRemoteNodeRuntimeStore } from './cleanup/remote-node-runtime-store-gc'
import { remoteNodeRuntimeDir } from './node-runtime/orcad-remote-node-runtime'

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
  vi.mocked(createReadStream).mockReset()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function blockFirstFileRead(): Promise<() => void> {
  const blocked = Promise.withResolvers<() => void>()
  vi.mocked(createReadStream).mockImplementationOnce((path) => {
    let first = true
    return realCreateReadStream(path, {
      fs: {
        open,
        close,
        read(fd, buffer, offset, length, position, callback) {
          const resume = () => read(fd, buffer, offset, length, position, callback)
          if (first) {
            first = false
            blocked.resolve(resume)
          } else {
            resume()
          }
        }
      }
    })
  })
  return blocked.promise
}

const host = getRemoteHostPlatform('linux-x64')
const target = 'linux-x64-glibc'
const version = '0.1.0+111111111111'
const executableName = orcadStandaloneExecutable(target)

async function stagedSources(standalone = true) {
  const root = await makeTempDir('orca-local-install-')
  const source = join(root, 'source')
  const slot = join(root, '.orca-remote', `orcad-${version}`)
  const conn = createLocalOrcadHostTransport({ signal: new AbortController().signal })
  await mkdir(source)
  if (standalone) {
    await writeFile(join(source, executableName), 'original', { mode: 0o755 })
  }
  return {
    root,
    source,
    slot,
    options: {
      conn,
      host,
      target,
      localOrcadDir: source,
      nodeRuntimeArchive: () => Promise.reject(new Error('unexpected archive acquisition')),
      skipExecutableChmod: true,
      requiredArtifacts: ['.version', executableName]
    } as const
  }
}

async function completeLocalSlot(
  options: Awaited<ReturnType<typeof stagedSources>>['options'],
  slot: string
) {
  await fenceLocalInstall(options.conn, host, slot, {
    fileName: '.orca-fence-owner',
    token: 'local-install-fixture'
  })
  await mkdir(slot)
  await writeFile(join(slot, '.version'), version)
  await writeFile(join(slot, executableName), 'original')
  await writeFile(join(slot, '.install-complete'), 'keep')
}

async function seedRecordedRuntime(
  runtime: string,
  conn: ReturnType<typeof createLocalOrcadHostTransport>
) {
  const node = join(runtime, 'bin', 'node')
  await mkdir(join(runtime, 'bin'), { recursive: true })
  await writeFile(node, 'fixture', { mode: 0o755 })
  await writeFile(join(runtime, '.verified'), '')
  const signature = (
    await execCommand(conn, `stat -L -c '%d:%i:%s:%y:%z' ${quotePosixShell(node)}`)
  ).trim()
  await writeFile(
    join(runtime, '.verified-stat'),
    `${pinnedNodeRuntimeAsset(target).executableSha256}:${signature}\n`
  )
}

describe.skipIf(process.platform === 'win32')('local Orca staging', () => {
  it.skipIf(process.platform !== 'linux').each(['uploaded', 'reused'])(
    'reclaims a killed writer’s stage from a %s slot while preserving a live stage',
    async (result) => {
      const { options, slot } = await stagedSources()
      if (result === 'reused') {
        await completeLocalSlot(options, slot)
      }
      const store = join(slot, '..', '.local-uploads')
      await mkdir(store, { recursive: true })
      const startWriter = async (name: string) => {
        const stage = join(store, `.local-upload-${name}`)
        const child = spawnProcess({
          program: 'sh',
          args: [
            '-c',
            'exec 9<>"$1.owner"; flock -xn 9 && mkdir "$1" && printf READY && IFS= read -r line',
            'stage-writer',
            stage
          ]
        })
        const closed = once(child, 'close')
        const ready = await Promise.race([once(child.stdout, 'data'), closed])
        expect(String(ready[0])).toBe('READY')
        return { stage, child, closed }
      }
      const live = await startWriter('live')
      try {
        const crashed = await startWriter('crashed')
        crashed.child.kill('SIGKILL')
        await crashed.closed
        await expect(installOrcadBundle(options, version, slot)).resolves.toBe(result)
        if (result === 'reused') {
          expect(await readFile(join(slot, '.install-complete'), 'utf8')).toBe('keep')
        }
        expect(
          (await readdir(store)).filter((name) => name.startsWith('.local-upload-')).sort()
        ).toEqual(['.local-upload-live', '.local-upload-live.owner'])
      } finally {
        live.child.stdin.end()
        await live.closed
      }
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'leaves unverifiable legacy locks intact and diagnoses a stale ownerless lock',
    async () => {
      const { slot, options } = await stagedSources()
      const owner = { fileName: '.orca-fence-owner', token: 'local-install-fixture' }
      await fenceLocalInstall(options.conn, host, slot, owner)
      const lock = join(slot, RELAY_INSTALL_LOCK_NAME)
      await mkdir(lock, { recursive: true })
      const inode = (await lstat(lock)).ino

      await expect(
        acquireInstallLock(options.conn, slot, host, { owner, waitTimeoutMs: 0 })
      ).rejects.toThrow('another install is still in progress')
      const stale = new Date('2000-01-01T00:00:00Z')
      await utimes(lock, stale, stale)
      await expect(
        acquireInstallLock(options.conn, slot, host, { owner, waitTimeoutMs: 0 })
      ).rejects.toThrow(`Cannot verify the owner of stale Orca install lock ${lock}`)
      expect((await lstat(lock)).ino).toBe(inode)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'reclaims retired copies on retry while preserving another attempt’s private copy',
    async () => {
      const { options, slot } = await stagedSources()
      const live = join(slot, '.local-upload-live')
      const retired = ['.local-upload-older', '.local-upload-old'].map((name) => join(slot, name))
      await mkdir(live, { recursive: true })
      for (const stage of retired) {
        await mkdir(stage)
        await writeFile(join(stage, 'partial'), 'staged bytes')
        await writeFile(`${stage}.retired`, '')
      }

      await expect(installOrcadBundle(options, version, slot)).resolves.toBe('uploaded')
      expect((await readdir(slot)).filter((name) => name.startsWith('.local-upload-'))).toEqual([
        '.local-upload-live'
      ])
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'refuses publication by a stale installer after its successor completes',
    async () => {
      const { root, slot, options } = await stagedSources()
      const resumeRead = blockFirstFileRead()
      const first = installOrcadBundle(options, version, slot)
      const outcome = first.catch((error: unknown) => error)
      const release = await Promise.race([
        resumeRead,
        first.then(() => {
          throw new Error('Copy did not block')
        })
      ])
      try {
        const uploads = join(slot, '..', '.local-uploads')
        const live = (await readdir(uploads)).sort()
        expect(live).toEqual([expect.stringMatching(/^\.local-upload-/), `${live[0]}.owner`])
        const aged = new Date('2000-01-01T00:00:00Z')
        await utimes(join(slot, RELAY_INSTALL_LOCK_NAME), aged, aged)
        const successor = join(root, 'successor')
        await mkdir(successor)
        await writeFile(join(successor, executableName), 'successor', { mode: 0o755 })
        await expect(
          installOrcadBundle(
            {
              ...options,
              conn: createLocalOrcadHostTransport(),
              localOrcadDir: successor
            },
            version,
            slot
          )
        ).resolves.toBe('uploaded')
        expect((await readdir(uploads)).sort()).toEqual(live)
      } finally {
        release()
        await outcome
      }
      expect(await outcome).toMatchObject({ name: 'OrcadInstallTakenOverError' })
      expect(await readFile(join(slot, executableName), 'utf8')).toBe('successor')
      expect((await stat(join(slot, '.install-complete'))).isFile()).toBe(true)
    }
  )

  it.skipIf(process.platform !== 'linux').each(['bundled', 'marker-free default'])(
    'pins the %s runtime before the copy can stall and GC can run',
    async (pin) => {
      const { root, source, slot, options } = await stagedSources(false)
      const bundled = join(root, 'bundled-node')
      const body = '#!/bin/sh\necho v24.99.1\n'
      const digest =
        pin === 'bundled'
          ? createHash('sha256').update(body).digest('hex')
          : pinnedNodeRuntimeAsset(target).executableSha256
      const installed = remoteNodeRuntimeDir(host, slot, target, digest)
      await (pin === 'bundled'
        ? writeFile(bundled, body, { mode: 0o755 })
        : seedRecordedRuntime(installed, options.conn))
      await writeFile(join(source, pin === 'bundled' ? '.runtime-node' : '.version'), `${digest}\n`)
      await mkdir(slot, { recursive: true })
      await writeFile(join(slot, '.install-complete'), '')
      const resumeRead = blockFirstFileRead()
      const first = installOrcadBundle(
        {
          ...options,
          ...(pin === 'bundled'
            ? {
                bundledNodeExecutablePath: bundled,
                expectedNodeSha256: digest,
                expectedNodeVersion: '24.99.1'
              }
            : { recordedNodeRuntimeProbe: true }),
          requiredArtifacts: ['.runtime-node', '.version']
        },
        version,
        slot
      )
      const release = await Promise.race([
        resumeRead,
        first.then(() => {
          throw new Error('Copy did not block')
        })
      ])
      try {
        const generic = createLocalOrcadHostTransport()
        await expect(lstat(join(slot, '.install-complete'))).rejects.toMatchObject({
          code: 'ENOENT'
        })
        const newer = remoteNodeRuntimeDir(host, slot, target, 'f'.repeat(64))
        const unused = remoteNodeRuntimeDir(host, slot, target, 'a'.repeat(64))
        for (const dir of [newer, unused]) {
          await mkdir(dir)
          await writeFile(join(dir, '.verified'), '')
        }
        const aged = new Date('2000-01-01T00:00:00Z')
        await utimes(join(installed, '.verified'), aged, aged)
        await utimes(join(unused, '.verified'), aged, aged)
        await gcRemoteNodeRuntimeStore(generic, host, root, { currentPins: [] })
        await expect(lstat(unused)).rejects.toMatchObject({ code: 'ENOENT' })
        expect((await stat(join(installed, 'bin', 'node'))).isFile()).toBe(true)
      } finally {
        release()
        await first
      }
      expect(await first).toBe('uploaded')
      expect(await readFile(join(slot, '.runtime-node'), 'utf8')).toBe(`${digest}\n`)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'holds the install lock until an interrupted file copy closes and can then retry',
    async () => {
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
      const blocked = blockFirstFileRead()
      const install = installOrcadBundle(options, version, slot)
      const release = await Promise.race([
        blocked,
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
    }
  )
})
