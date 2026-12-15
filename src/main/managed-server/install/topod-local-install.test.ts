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
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnProcess } from '@topo/process-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pinnedNodeRuntimeAsset } from '../../../shared/node-runtime/node-runtime-pin'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { topodStandaloneExecutable } from '../../../shared/remote-runtime/topod-distribution/topod-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { createLocalTopodHostTransport } from './topod-local-host-transport'
import { fenceLocalInstall } from './topod-local-install'
import { installTopodBundle } from './topod-remote-install'
import { cachedTopodSlotInstalled } from './topod-remote-install-cached-probe'
import { removeRemoteInstallVersionDir } from './remote-install-gc'
import { TOPOD_INSTALL_MODEL } from './remote-install-model'
import { acquireInstallLock } from './remote-install-lock'
import {
  tryCreateInstallLockCommand,
  posixStealInstallLockCommand
} from './remote-install-lock-commands'
import { gcRemoteNodeRuntimeStore } from './remote-node-runtime-store-gc'
import { withRuntimeStoreLock } from './remote-node-runtime-store-lock'
import { ensureRemoteTopodNodeRuntime, remoteNodeRuntimeDir } from './topod-remote-node-runtime'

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
const executableName = topodStandaloneExecutable(target)

async function stagedSources(standalone = true) {
  const root = await makeTempDir('topo-local-install-')
  const source = join(root, 'source')
  const slot = join(root, '.topo-remote', `topod-${version}`)
  const conn = createLocalTopodHostTransport({ signal: new AbortController().signal })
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
      localTopodDir: source,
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
    fileName: '.topo-fence-owner',
    token: 'local-install-fixture'
  })
  await mkdir(slot)
  await writeFile(join(slot, '.version'), version)
  await writeFile(join(slot, executableName), 'original')
  await writeFile(join(slot, '.install-complete'), 'keep')
}

async function seedRecordedRuntime(
  runtime: string,
  conn: ReturnType<typeof createLocalTopodHostTransport>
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

describe.skipIf(process.platform === 'win32')('local Topo staging', () => {
  it.skipIf(process.platform !== 'linux')(
    'waits through repeated gate contention without replaying the fenced work',
    async () => {
      const { root, slot } = await stagedSources()
      const bin = join(root, 'bin')
      const attempts = join(root, 'attempts')
      const writes = join(root, 'writes')
      await mkdir(bin)
      await writeFile(attempts, '0')
      await writeFile(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      const base = createLocalTopodHostTransport()
      const flock = quotePosixShell((await execCommand(base, 'command -v flock')).trim())
      const counter = quotePosixShell(attempts)
      await writeFile(
        join(bin, 'flock'),
        [
          '#!/bin/sh',
          `attempt=$(cat ${counter}); attempt=$((attempt + 1)); echo "$attempt" > ${counter}`,
          '[ "$attempt" -gt 4 ] || exit 1',
          `exec ${flock} "$@"`
        ].join('\n'),
        { mode: 0o755 }
      )
      const conn = {
        ...base,
        withCommandFence: (fence: string) =>
          base.withCommandFence!(`PATH=${quotePosixShell(bin)}:"$PATH"; export PATH; ${fence}`)
      }
      const owner = { fileName: '.topo-fence-owner', token: 'local-install-fixture' }
      const fenced = await fenceLocalInstall(conn, host, slot, owner)
      await acquireInstallLock(base, slot, host, { owner, waitTimeoutMs: 0 })

      await execCommand(fenced, `echo ran >> ${quotePosixShell(writes)}`, { timeoutMs: 10_000 })
      expect((await readFile(attempts, 'utf8')).trim()).toBe('5')
      expect(await readFile(writes, 'utf8')).toBe('ran\n')
    }
  )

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
        await expect(installTopodBundle(options, version, slot)).resolves.toBe(result)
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
    'leaves no ownerless lock when the installer dies before publication',
    async () => {
      const { root, slot, options } = await stagedSources()
      const base = options.conn
      const owner = { fileName: '.topo-fence-owner', token: 'local-install-fixture' }
      await fenceLocalInstall(base, host, slot, owner)
      const lock = join(slot, RELAY_INSTALL_LOCK_NAME)
      const bin = join(root, 'bin')
      await mkdir(bin)
      // Kill only the command shell running the lock publication, after it has prepared ownership.
      const mv = quotePosixShell((await execCommand(base, 'command -v mv')).trim())
      await writeFile(
        join(bin, 'mv'),
        `#!/bin/sh\nif [ "$1" = '-nT' ]; then kill -KILL "$PPID"; exit 1; fi\nexec ${mv} "$@"\n`,
        { mode: 0o755 }
      )
      const interrupted = {
        ...base,
        exec: (...[command, execOptions]: Parameters<typeof base.exec>) =>
          base.exec(`PATH=${quotePosixShell(bin)}:"$PATH"; export PATH; ${command}`, execOptions),
        execWithClosedStdin: undefined
      }

      await expect(
        acquireInstallLock(interrupted, slot, host, { owner, waitTimeoutMs: 0 })
      ).rejects.toThrow()
      await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(join(`${lock}.pending`, owner.fileName), 'utf8')).toBe(owner.token)

      await acquireInstallLock(base, slot, host, { owner, waitTimeoutMs: 0 })
      expect(await readFile(join(lock, owner.fileName), 'utf8')).toBe(owner.token)
      await expect(lstat(`${lock}.pending`)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'leaves unverifiable legacy locks intact and diagnoses a stale ownerless lock',
    async () => {
      const { slot, options } = await stagedSources()
      const owner = { fileName: '.topo-fence-owner', token: 'local-install-fixture' }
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
      ).rejects.toThrow(`Cannot verify the owner of stale Topo install lock ${lock}`)
      expect((await lstat(lock)).ino).toBe(inode)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'reports an owner lease lock failure and leaves the private stage intact',
    async () => {
      const { root, slot, options } = await stagedSources()
      const stage = join(slot, '..', '.local-uploads', '.local-upload-abandoned')
      await mkdir(stage, { recursive: true })
      await writeFile(`${stage}.owner`, '')
      const bin = join(root, 'bin')
      await mkdir(bin)
      const base = options.conn
      const flock = quotePosixShell((await execCommand(base, 'command -v flock')).trim())
      await writeFile(
        join(bin, 'flock'),
        `#!/bin/sh\n[ "$2" = 9 ] && exit 69\nexec ${flock} "$@"\n`,
        {
          mode: 0o755
        }
      )
      const conn = {
        ...base,
        withCommandFence: (fence: string) =>
          base.withCommandFence!(`PATH=${quotePosixShell(bin)}:"$PATH"; export PATH; ${fence}`)
      }

      await expect(installTopodBundle({ ...options, conn }, version, slot)).rejects.toThrow(
        `Could not lock local Topo upload owner ${stage}.owner`
      )
      expect((await lstat(stage)).isDirectory()).toBe(true)
      expect((await lstat(`${stage}.owner`)).isFile()).toBe(true)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'uses a writable gate descriptor and reports lock errors without retaining the runtime-store lock',
    async () => {
      const { root, slot } = await stagedSources()
      const bin = join(root, 'bin')
      const fail = join(root, 'fail-flock')
      await mkdir(bin)
      const base = createLocalTopodHostTransport()
      const realFlock = quotePosixShell((await execCommand(base, 'command -v flock')).trim())
      await writeFile(
        join(bin, 'flock'),
        [
          '#!/bin/sh',
          'case "$*" in *" 8")',
          "flags=$(awk '/^flags:/ {print substr($2,length($2),1)}' /proc/self/fdinfo/8);",
          'case "$flags" in 1|2) ;; *) echo "exclusive lock requires write access" >&2; exit 69;; esac;',
          `if [ -e ${quotePosixShell(fail)} ]; then echo "locking unsupported" >&2; exit 69; fi;;`,
          'esac',
          `exec ${realFlock} "$@"`
        ].join('\n'),
        { mode: 0o755 }
      )
      const conn = {
        ...base,
        exec: (...[command, options]: Parameters<typeof base.exec>) =>
          base.exec(`PATH=${quotePosixShell(bin)}:"$PATH"; export PATH; ${command}`, options),
        execWithClosedStdin: undefined
      }
      const owner = { fileName: '.topo-fence-owner', token: 'local-install-fixture' }
      await fenceLocalInstall(conn, host, slot, owner)
      await acquireInstallLock(conn, slot, host, { owner, waitTimeoutMs: 0 })

      const store = join(root, 'runtimes')
      await writeFile(fail, '')
      const gateCommand = tryCreateInstallLockCommand(
        host,
        join(slot, RELAY_INSTALL_LOCK_NAME),
        owner
      )
      await expect(
        withRuntimeStoreLock(conn, host, store, () => execCommand(conn, gateCommand))
      ).rejects.toThrow('Could not lock the local server staging gate on the install filesystem')
      await expect(lstat(join(store, '.store-lock'))).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(
        acquireInstallLock(conn, slot, host, { owner, signal: AbortSignal.timeout(1_000) })
      ).rejects.toThrow('Could not lock the local server staging gate on the install filesystem')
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

      await expect(installTopodBundle(options, version, slot)).resolves.toBe('uploaded')
      expect((await readdir(slot)).filter((name) => name.startsWith('.local-upload-'))).toEqual([
        '.local-upload-live'
      ])
    }
  )

  it.skipIf(process.platform !== 'linux').each(['flock', 'ln', 'mv'])(
    'refuses local staging when %s fails and leaves regular POSIX installs available',
    async (program) => {
      const { root, slot, options } = await stagedSources()
      const bin = join(root, 'bin')
      await mkdir(bin)
      await writeFile(join(bin, program), '#!/bin/sh\nexit 69\n', { mode: 0o755 })
      const base = createLocalTopodHostTransport()
      const conn = {
        ...base,
        exec: (...[command, options]: Parameters<typeof base.exec>) =>
          base.exec(`PATH=${quotePosixShell(bin)}:"$PATH"; export PATH; ${command}`, options),
        execWithClosedStdin: undefined
      }
      const lock = join(slot, RELAY_INSTALL_LOCK_NAME)
      const owner = { fileName: '.topo-fence-owner', token: 'ssh-contender' }
      await expect(installTopodBundle({ ...options, conn }, version, slot)).rejects.toThrow(
        'Local server update staging requires flock, ln -T and mv -T'
      )
      await expect(lstat(slot)).rejects.toMatchObject({ code: 'ENOENT' })
      await mkdir(slot)
      expect((await execCommand(conn, tryCreateInstallLockCommand(host, lock, owner))).trim()).toBe(
        'OK'
      )
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'collects a complete idle slot whose publication lock was abandoned',
    async () => {
      const { slot } = await stagedSources()
      const lock = join(slot, RELAY_INSTALL_LOCK_NAME)
      const owner = { fileName: '.topo-fence-owner', token: 'local-install-fixture' }
      const conn = createLocalTopodHostTransport()
      await fenceLocalInstall(conn, host, slot, owner)
      await mkdir(slot)
      expect((await execCommand(conn, tryCreateInstallLockCommand(host, lock, owner))).trim()).toBe(
        'OK'
      )
      await writeFile(join(slot, TOPOD_INSTALL_MODEL.installCompleteFilename), '')
      const aged = new Date('2000-01-01T00:00:00Z')
      await utimes(lock, aged, aged)

      await expect(
        removeRemoteInstallVersionDir(conn, TOPOD_INSTALL_MODEL, slot, host, {
          isDirLive: async () => false
        })
      ).resolves.toBe(true)
      await expect(lstat(slot)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'installs through a POSIX client without flock after a Linux writer used the shared home',
    async () => {
      const { root, slot, options } = await stagedSources()
      await expect(installTopodBundle(options, version, slot)).resolves.toBe('uploaded')
      expect((await lstat(join(slot, '..', '.local-install-fence'))).isFile()).toBe(true)

      const bin = join(root, 'posix-bin')
      await mkdir(bin)
      const base = options.conn
      for (const command of [
        'awk',
        'cat',
        'date',
        'grep',
        'head',
        'mkdir',
        'mv',
        'rm',
        'sed',
        'stat',
        'touch',
        'tr'
      ]) {
        await symlink((await execCommand(base, `command -v ${command}`)).trim(), join(bin, command))
      }
      const conn = {
        ...base,
        cleanupTransport: undefined,
        execWithClosedStdin: undefined,
        exec: (...[command, execOptions]: Parameters<typeof base.exec>) =>
          base.exec(`PATH=${quotePosixShell(bin)}; export PATH; ${command}`, execOptions)
      }
      const macHost = getRemoteHostPlatform('darwin-x64')
      const remoteVersion = '0.1.1+222222222222'
      const remoteSlot = join(slot, '..', `topod-${remoteVersion}`)
      const lock = join(remoteSlot, RELAY_INSTALL_LOCK_NAME)
      await mkdir(lock, { recursive: true })
      await writeFile(join(lock, '.topo-fence-owner'), 'old-ssh-writer')
      const aged = new Date('2000-01-01T00:00:00Z')
      await utimes(lock, aged, aged)

      await expect(
        installTopodBundle({ ...options, conn, host: macHost }, remoteVersion, remoteSlot)
      ).resolves.toBe('uploaded')
      expect(await readFile(join(remoteSlot, '.version'), 'utf8')).toBe(remoteVersion)
      await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'blocks a POSIX contender while an owner holds the publication gate',
    async () => {
      const { slot } = await stagedSources()
      const lock = join(slot, RELAY_INSTALL_LOCK_NAME)
      const owner = { fileName: '.topo-fence-owner', token: 'local-install-fixture' }
      const conn = createLocalTopodHostTransport()
      const fenced = await fenceLocalInstall(conn, host, slot, owner)
      await mkdir(slot)
      expect((await execCommand(conn, tryCreateInstallLockCommand(host, lock, owner))).trim()).toBe(
        'OK'
      )
      const aged = new Date('2000-01-01T00:00:00Z')
      await utimes(lock, aged, aged)

      const publishing = await fenced.exec('printf READY; IFS= read -r line')
      const closed = once(publishing, 'close')
      try {
        expect(String((await once(publishing, 'data'))[0])).toBe('READY')
        const contender = { ...owner, token: 'ssh-contender' }
        expect(
          (
            await execCommand(conn, posixStealInstallLockCommand(host, lock, 1_200, contender))
          ).trim()
        ).toBe('BUSY')
        expect(await readFile(join(lock, owner.fileName), 'utf8')).toBe(owner.token)
      } finally {
        publishing.stdin.end('\n')
        await closed
      }
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'does not take over a direct writer with a foreign boot identity',
    async () => {
      const { slot } = await stagedSources()
      const conn = createLocalTopodHostTransport()
      const lock = join(slot, RELAY_INSTALL_LOCK_NAME)
      const owner = { fileName: '.topo-fence-owner', token: 'ssh-writer' }
      const contender = { ...owner, token: 'local-install-contender' }
      await fenceLocalInstall(conn, host, slot, contender)
      await mkdir(slot)
      await execCommand(conn, tryCreateInstallLockCommand(host, lock, owner))
      await writeFile(join(lock, '.boot-id'), 'linux:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa:1')

      expect(
        (await execCommand(conn, posixStealInstallLockCommand(host, lock, 1_200, contender))).trim()
      ).toBe('BUSY')
      expect(await readFile(join(lock, owner.fileName), 'utf8')).toBe(owner.token)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'refuses publication by a stale installer after its successor completes',
    async () => {
      const { root, slot, options } = await stagedSources()
      const resumeRead = blockFirstFileRead()
      const first = installTopodBundle(options, version, slot)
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
          installTopodBundle(
            {
              ...options,
              conn: createLocalTopodHostTransport(),
              localTopodDir: successor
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
      expect(await outcome).toMatchObject({ name: 'TopodInstallTakenOverError' })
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
      const first = installTopodBundle(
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
        const generic = createLocalTopodHostTransport()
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
    'reports a conflicting complete slot without replacing its runtime reference',
    async () => {
      const { source, slot, options } = await stagedSources(false)
      const candidate = 'a'.repeat(64)
      const stored = 'b'.repeat(64)
      await writeFile(join(source, '.runtime-node'), `${candidate}\n`)
      await mkdir(slot, { recursive: true })
      await writeFile(join(slot, '.runtime-node'), `${stored}\n`)
      await writeFile(join(slot, '.version'), version)
      await writeFile(join(slot, '.install-complete'), 'original')

      await expect(
        installTopodBundle(
          { ...options, expectedNodeSha256: candidate, requiredArtifacts: ['.version'] },
          version,
          slot
        )
      ).rejects.toThrow(
        `Complete Topo slot ${slot} pins Node digest ${stored} rather than candidate ${candidate}.`
      )
      expect(await readFile(join(slot, '.runtime-node'), 'utf8')).toBe(`${stored}\n`)
      expect(await readFile(join(slot, '.install-complete'), 'utf8')).toBe('original')
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'checks the requested artifacts even when the recorded default probe is warm',
    async () => {
      const { source, slot, options } = await stagedSources()
      const conn = createLocalTopodHostTransport()
      for (const artifact of [
<<<<<<< HEAD:src/main/managed-server/install/topod-local-install.test.ts
        ...TOPOD_INSTALL_MODEL.requiredArtifacts(host),
=======
        ...ORCAD_INSTALL_MODEL.requiredArtifacts(host, target),
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/managed-server/install/orcad-local-install.test.ts
        '.install-complete'
      ]) {
        const path = join(slot, artifact)
        await mkdir(join(path, '..'), { recursive: true })
        await writeFile(path, '')
      }
      await seedRecordedRuntime(remoteNodeRuntimeDir(host, slot, target), conn)
      expect(await cachedTopodSlotInstalled({ conn, host, target }, slot)).toBe(true)

      await writeFile(join(source, 'required.js'), 'candidate')
      await expect(
        installTopodBundle(
          {
            ...options,
            conn,
            recordedNodeRuntimeProbe: true,
            requiredArtifacts: ['required.js']
          },
          version,
          slot
        )
      ).resolves.toBe('uploaded')
      expect(await readFile(join(slot, 'required.js'), 'utf8')).toBe('candidate')
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'requires bin/orca-terminal-host in Linux glibc completeness probes and omits it on musl/compat',
    async () => {
      const { slot } = await stagedSources()
      const conn = createLocalOrcadHostTransport()
      const glibcTarget = 'linux-x64-glibc' as const
      const glibcArtifacts = ORCAD_INSTALL_MODEL.requiredArtifacts(host, glibcTarget)
      expect(glibcArtifacts).toContain('bin/orca-terminal-host')
      expect(ORCAD_INSTALL_MODEL.requiredArtifacts(host, 'linux-x64-musl')).not.toContain(
        'bin/orca-terminal-host'
      )
      expect(ORCAD_INSTALL_MODEL.requiredArtifacts(host, 'linux-x64-glibc217')).not.toContain(
        'bin/orca-terminal-host'
      )

      for (const artifact of [...glibcArtifacts, '.install-complete']) {
        if (artifact === 'bin/orca-terminal-host') {
          continue
        }
        const path = join(slot, artifact)
        await mkdir(join(path, '..'), { recursive: true })
        await writeFile(path, '')
      }
      await seedRecordedRuntime(remoteNodeRuntimeDir(host, slot, glibcTarget), conn)
      expect(await cachedOrcadSlotInstalled({ conn, host, target: glibcTarget }, slot)).toBe(false)

      const terminalHostPath = join(slot, 'bin/orca-terminal-host')
      await mkdir(join(terminalHostPath, '..'), { recursive: true })
      await writeFile(terminalHostPath, '')
      expect(await cachedOrcadSlotInstalled({ conn, host, target: glibcTarget }, slot)).toBe(true)
    }
  )

  it('releases the runtime-store lock and stage after aborting a running bundled Node self-test', async () => {
    const root = await makeTempDir('topo-node-promotion-abort-')
    const controller = new AbortController()
    const host = getRemoteHostPlatform('linux-x64')
    const slotDir = join(root, '.topo-remote', 'topod-0.1.0+111111111111')
    const bundledNode = join(root, 'bundled-node')
    const entered = join(root, 'self-test-entered')
    const script = `#!/bin/sh\nprintf started > ${quotePosixShell(entered)}\nexec sleep 30\n`
    await writeFile(bundledNode, script)
    const promoting = ensureRemoteTopodNodeRuntime({
      conn: createLocalTopodHostTransport({ signal: controller.signal }),
      host,
      slotDir,
      target: 'linux-x64-glibc',
      archivePath: () => Promise.reject(new Error('should not download upstream Node')),
      bundledNodeExecutablePath: bundledNode,
      expectedNodeSha256: createHash('sha256').update(script).digest('hex'),
      expectedNodeVersion: '24.99.1'
    })
    const rejected = expect(promoting).rejects.toMatchObject({ name: 'AbortError' })
    const storeDir = join(root, '.topo-remote', 'runtimes')
    try {
      await vi.waitFor(async () => expect(await readFile(entered, 'utf8')).toBe('started'))
      expect(await readdir(storeDir)).toContain('.store-lock')
    } finally {
      controller.abort()
      await rejected
    }
    expect(await readdir(storeDir)).toEqual([])
  })

  it.skipIf(process.platform !== 'linux')(
    'holds the install lock until an interrupted file copy closes and can then retry',
    async () => {
      const root = await makeTempDir('topo-local-install-abort-')
      const source = join(root, 'source')
      const slot = join(root, '.topo-remote', 'topod-0.1.0+111111111111')
      const target = 'linux-x64-glibc'
      await mkdir(source)
      // A standalone fixture avoids the unrelated Node archive acquisition path.
      await writeFile(join(source, topodStandaloneExecutable(target)), 'fixture', { mode: 0o755 })
      const marker = join(slot, '.install-complete')
      const lock = join(slot, RELAY_INSTALL_LOCK_NAME)
      await mkdir(slot, { recursive: true })
      await writeFile(marker, '') // Stale marker for the incomplete slot.

      const controller = new AbortController()
      const options = {
        conn: createLocalTopodHostTransport({ signal: controller.signal }),
        host: getRemoteHostPlatform('linux-x64'),
        localTopodDir: source,
        target,
        nodeRuntimeArchive: () => Promise.reject(new Error('unexpected Node archive request')),
        requiredArtifacts: ['.version', topodStandaloneExecutable(target)],
        skipExecutableChmod: true
      } as const
      const version = '0.1.0+111111111111'
      const blocked = blockFirstFileRead()
      const install = installTopodBundle(options, version, slot)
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

      const retry = { ...options, conn: createLocalTopodHostTransport() }
      await expect(
        installTopodBundle({ ...retry, requiredArtifacts: ['missing.js'] }, version, slot)
      ).rejects.toThrow('missing required artifacts')
      await expect(lstat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(installTopodBundle(retry, version, slot)).resolves.toBe('uploaded')
      expect(await readFile(join(slot, topodStandaloneExecutable(target)), 'utf8')).toBe('fixture')
      expect((await stat(marker)).isFile()).toBe(true)
    }
  )
})
