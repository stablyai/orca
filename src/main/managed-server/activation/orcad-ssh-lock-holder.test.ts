// Real /bin/sh + real flock tests for Linux SSH install-lock and activation-lock holder recovery.
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Duplex } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { captureOrcadStateSnapshotCommand } from '../host-state/orcad-state-snapshot'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { installOrcadBundle } from '../install/orcad-remote-install'
import {
  execOrcadRemote,
  launchOrcadAndAwaitReadiness
} from '../install/orcad-remote-runtime-control'
import { prepareOrcadLaunchSshAuth } from '../install/launch/orcad-ssh-auth-sock'
import {
  acquireInstallLock,
  RemoteInstallLockBusyError
} from '../install/install-lock/remote-install-lock'
import {
  startInstallLockHolder,
  startSshInstallLockHolder
} from '../install/install-lock/remote-install-lock-holder'
import { INSTALL_LOCK_HOLDER_FILENAME } from '../install/install-lock/remote-install-lock-holder-commands'
import type { RemoteCommandChannel } from '../install/remote-install-transport'
import { ORCAD_FENCE_OWNER_FILENAME, OrcadFenceLostError } from './orcad-activation-fence-scope'
import {
  withOrcadActivationLock,
  withStaleOrcadActivationRecoveryLock
} from './orcad-activation-lock'
import { orcadActivationFenceLockDir } from './orcad-activation-transaction'

const LINUX_HOST = getRemoteHostPlatform('linux-x64')
const hasFlock =
  process.platform !== 'win32' && spawnSync('/bin/sh', ['-c', 'command -v flock']).status === 0

const SSH_TARGET: SshTarget = {
  id: 'ssh-lock-test',
  label: 'ssh-lock-test',
  host: '127.0.0.1',
  port: 22,
  username: 'tester'
}

const roots: string[] = []
const children: ChildProcessWithoutNullStreams[] = []
const pidsToKill: number[] = []

afterEach(() => {
  for (const pid of pidsToKill.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already exited.
    }
  }
  for (const child of children.splice(0)) {
    child.kill('SIGKILL')
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function wrapShChild(
  child: ChildProcessWithoutNullStreams,
  onClose?: () => void,
  onWrite?: (chunk: string) => boolean
): RemoteCommandChannel {
  const duplex = new Duplex({
    emitClose: false,
    read() {
      child.stdout.resume()
    },
    write(chunk: Buffer, _encoding, cb) {
      if (onWrite?.(chunk.toString()) === false) {
        cb()
        return
      }
      child.stdin.write(chunk, cb)
    },
    final(cb) {
      child.stdin.end(cb)
    }
  })
  let exitCode: number | null = null
  child.stdout.on('data', (chunk: Buffer) => {
    if (!duplex.push(chunk)) {
      child.stdout.pause()
    }
  })
  child.stdout.on('end', () => duplex.push(null))
  child.stdin.on('error', () => {})
  child.on('exit', (code, signal) => {
    exitCode = code
    duplex.emit('exit', code, signal)
  })
  child.on('close', (code, signal) => {
    onClose?.()
    duplex.emit('close', exitCode ?? code, signal)
  })
  child.on('error', (error) => duplex.destroy(error))
  return Object.assign(duplex, {
    stdin: child.stdin,
    stderr: child.stderr,
    close: () => {
      child.stdin.end()
    }
  })
}

type ChannelEntry = { child?: ChildProcessWithoutNullStreams; command: string }

type ShTransportOptions = {
  env?: NodeJS.ProcessEnv
  maxSessions?: number
  canRunConcurrentExecCommands?: boolean
  hasPersistentAgentForwarding?: boolean
  onUploadDirectory?: (localDir: string, remoteDir: string) => Promise<void>
  onChannelWrite?: (command: string, chunk: string) => boolean
}

type ShTransportHandle = {
  conn: OrcadHostTransport & { canRunConcurrentExecCommands(): boolean }
  openChannels: Set<ChannelEntry>
  commands: string[]
  crash: (opts?: { keepOrphanedCommands?: boolean }) => void
  dropHolderOnly: () => void
}

function createShSshTransport(options: ShTransportOptions = {}): ShTransportHandle {
  const openChannels = new Set<ChannelEntry>()
  const commands: string[] = []
  let crashed = false
  const conn: OrcadHostTransport & { canRunConcurrentExecCommands(): boolean } = {
    getTarget: () => SSH_TARGET,
    usesSystemSshTransport: () => false,
    getConnectGeneration: () => 1,
    canRunConcurrentExecCommands: () => options.canRunConcurrentExecCommands ?? true,
    ...(options.hasPersistentAgentForwarding ? { hasPersistentAgentForwarding: () => true } : {}),
    exec: async (command) => {
      if (crashed) {
        throw new Error('Not connected')
      }
      commands.push(command)
      if (options.maxSessions !== undefined && openChannels.size >= options.maxSessions) {
        throw Object.assign(new Error('Channel open failure: open failed'), { reason: 2 })
      }
      const child = spawn('/bin/sh', ['-c', command], { env: options.env ?? process.env })
      children.push(child)
      const entry: ChannelEntry = { child, command }
      openChannels.add(entry)
      return wrapShChild(
        child,
        () => {
          openChannels.delete(entry)
        },
        options.onChannelWrite ? (chunk) => options.onChannelWrite!(command, chunk) : undefined
      )
    },
    writeFile: async (remotePath, contents) => {
      mkdirSync(dirname(remotePath), { recursive: true })
      writeFileSync(remotePath, contents)
    },
    uploadDirectory: async (localDir, remoteDir) => {
      if (options.onUploadDirectory) {
        await options.onUploadDirectory(localDir, remoteDir)
        return
      }
      mkdirSync(remoteDir, { recursive: true })
      cpSync(localDir, remoteDir, { recursive: true })
    }
  }
  return {
    conn,
    openChannels,
    commands,
    crash: ({ keepOrphanedCommands = false } = {}) => {
      crashed = true
      for (const entry of openChannels) {
        const isHolder = entry.command.includes('orca-install-lock-holder')
        if (entry.child && (!keepOrphanedCommands || isHolder)) {
          entry.child.stdin.end()
          entry.child.kill('SIGKILL')
        }
      }
    },
    dropHolderOnly: () => {
      for (const entry of openChannels) {
        if (entry.child && entry.command.includes('orca-install-lock-holder')) {
          entry.child.stdin.end()
          entry.child.kill('SIGKILL')
        }
      }
    }
  }
}

function makePathWithoutFlock(): string {
  const bin = makeTempDir('orca-no-flock-bin-')
  const tools =
    'sh cat mkdir rmdir mv rm ls grep head sleep stat date touch find tr sed wc chmod base64 gzip tar setsid timeout uname id'.split(
      ' '
    )
  for (const tool of tools) {
    const resolved = spawnSync('/bin/sh', ['-c', `command -v ${tool}`], {
      encoding: 'utf8'
    }).stdout.trim()
    if (resolved && existsSync(resolved)) {
      symlinkSync(resolved, join(bin, tool))
    }
  }
  return bin
}

function standaloneInstallOptions(
  conn: OrcadHostTransport,
  localOrcadDir: string,
  signal?: AbortSignal
) {
  return {
    conn,
    host: LINUX_HOST,
    localOrcadDir,
    target: 'linux-x64-glibc' as const,
    requiredArtifacts: ['orcad'],
    skipExecutableChmod: true,
    nodeRuntimeArchive: async () => {
      throw new Error('standalone slot should not fetch node')
    },
    signal
  }
}

describe.skipIf(!hasFlock)('Linux SSH install-lock and activation-lock holder recovery', () => {
  // Real flock takeover waits for two exited-holder probes 5 s apart.
  it('takes over a dead owner activation lock within seconds on the first retry', async () => {
    const remoteHome = makeTempDir('orca-ssh-act-takeover-')
    const owner1 = createShSshTransport()
    const owner2 = createShSshTransport()
    const entered = Promise.withResolvers<void>()
    const holdOwner1 = Promise.withResolvers<void>()
    const run1 = withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        entered.resolve()
        await holdOwner1.promise
      },
      () => {
        throw new Error('owner1 should acquire the activation lock')
      }
    )
    await entered.promise
    owner1.crash()
    const recovered = await withStaleOrcadActivationRecoveryLock(
      { conn: owner2.conn, host: LINUX_HOST, remoteHome, signal: AbortSignal.timeout(12_000) },
      async () => 'recovered'
    )
    expect(recovered).toBe('recovered')
    holdOwner1.resolve()
    await run1.catch(() => {})
  }, 20_000)

  // Real flock takeover waits for two exited-holder probes 5 s apart.
  it('takes over a dead owner slot install lock within seconds on retry', async () => {
    const root = makeTempDir('orca-ssh-slot-takeover-')
    const localDir = join(root, 'local-orcad')
    const remoteDir = join(root, 'orcad-1.0.0')
    mkdirSync(localDir, { recursive: true })
    writeFileSync(join(localDir, 'orcad'), '#!/bin/sh\necho ok\n', { mode: 0o755 })
    const uploading = Promise.withResolvers<void>()
    const holdUpload = Promise.withResolvers<void>()
    const owner1 = createShSshTransport({
      onUploadDirectory: async () => {
        uploading.resolve()
        await holdUpload.promise
        throw Object.assign(new Error('connection cut'), { sshChannelCloseConfirmed: false })
      }
    })
    const owner2 = createShSshTransport()
    const run1 = installOrcadBundle(
      standaloneInstallOptions(owner1.conn, localDir),
      '1.0.0',
      remoteDir
    )
    await uploading.promise
    owner1.crash()
    const result = await installOrcadBundle(
      standaloneInstallOptions(owner2.conn, localDir, AbortSignal.timeout(12_000)),
      '1.0.0',
      remoteDir
    )
    expect(result).toBe('uploaded')
    holdUpload.resolve()
    await run1.catch(() => {})
  }, 20_000)

  // Real flock takeover waits for a real state-copy child to release fd 7 plus two 5 s confirm probes.
  it('does not overtake while a leftover state command still runs, then takes over once it ends', async () => {
    const remoteHome = makeTempDir('orca-ssh-state-straggler-')
    const userDataDir = join(remoteHome, 'userdata')
    const snapshotDir = join(remoteHome, 'snapshots', 'pre-1')
    const baseDir = join(remoteHome, '.orca-remote')
    mkdirSync(join(userDataDir, 'profiles'), { recursive: true })
    writeFileSync(join(userDataDir, 'profiles', 'state.json'), '{"v":1}')
    const slowBin = makeTempDir('orca-slow-tar-')
    const tarStartedFlag = join(slowBin, 'tar-started')
    const tarReleaseFlag = join(slowBin, 'tar-release')
    const realTar = spawnSync('/bin/sh', ['-c', 'command -v tar'], {
      encoding: 'utf8'
    }).stdout.trim()
    writeFileSync(
      join(slowBin, 'tar'),
      `#!/bin/sh\n: > '${tarStartedFlag}'\nwhile [ ! -f '${tarReleaseFlag}' ]; do sleep 0.05; done\nexec '${realTar}' "$@"\n`
    )
    chmodSync(join(slowBin, 'tar'), 0o755)
    const owner1 = createShSshTransport({
      env: { ...process.env, PATH: `${slowBin}:${process.env.PATH ?? '/usr/bin:/bin'}` }
    })
    const owner2 = createShSshTransport()
    const holdOwner1 = Promise.withResolvers<void>()
    const copyFinished = Promise.withResolvers<void>()
    const run1 = withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        const cmd = captureOrcadStateSnapshotCommand(LINUX_HOST, userDataDir, snapshotDir, baseDir)
        void execOrcadRemote({ conn: owner1.conn, host: LINUX_HOST, remoteHome }, cmd).finally(() =>
          copyFinished.resolve()
        )
        await holdOwner1.promise
      },
      () => {
        throw new Error('owner1 should acquire lock')
      }
    )
    try {
      await vi.waitFor(() => expect(existsSync(tarStartedFlag)).toBe(true), { timeout: 5_000 })
      // Owner1 dies (holder exits), while the orphaned tar child still holds fd 7.
      owner1.crash({ keepOrphanedCommands: true })
      await expect(
        withStaleOrcadActivationRecoveryLock(
          { conn: owner2.conn, host: LINUX_HOST, remoteHome },
          async () => 'too-early'
        )
      ).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
      // Immediate refusal ran only one exited-holder probe (did not wait 6 s).
      expect(owner2.commands.filter((c) => c.includes('HOLDER_EXITED'))).toHaveLength(1)

      writeFileSync(tarReleaseFlag, '')
      await copyFinished.promise
      const recovered = await withStaleOrcadActivationRecoveryLock(
        { conn: owner2.conn, host: LINUX_HOST, remoteHome, signal: AbortSignal.timeout(12_000) },
        async () => 'recovered-after-tar'
      )
      expect(recovered).toBe('recovered-after-tar')
    } finally {
      writeFileSync(tarReleaseFlag, '')
      holdOwner1.resolve()
      await run1.catch(() => {})
    }
  }, 20_000)

  it('refuses a second run at once while a live holder owns the lock', async () => {
    const remoteHome = makeTempDir('orca-ssh-live-holder-')
    const owner1 = createShSshTransport()
    const owner2 = createShSshTransport()
    const entered = Promise.withResolvers<void>()
    const holdOwner1 = Promise.withResolvers<void>()
    const run1 = withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        entered.resolve()
        await holdOwner1.promise
        return 'owner1-done'
      },
      () => {
        throw new Error('owner1 should acquire lock')
      }
    )
    await entered.promise
    await expect(
      withStaleOrcadActivationRecoveryLock(
        { conn: owner2.conn, host: LINUX_HOST, remoteHome },
        async () => 'stolen'
      )
    ).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
    expect(owner2.commands.filter((c) => c.includes('HOLDER_EXITED'))).toHaveLength(1)

    const slotDir = makeTempDir('orca-ssh-live-slot-')
    const slotOwner = { fileName: ORCAD_FENCE_OWNER_FILENAME, token: 'slot-live' }
    await acquireInstallLock(owner1.conn, slotDir, LINUX_HOST, { owner: slotOwner })
    const slotHolder = await startSshInstallLockHolder(
      { conn: owner1.conn, host: LINUX_HOST },
      join(slotDir, '.install-lock'),
      slotOwner
    )
    expect(slotHolder).not.toBeNull()
    try {
      await expect(
        acquireInstallLock(owner2.conn, slotDir, LINUX_HOST, {
          owner: { fileName: ORCAD_FENCE_OWNER_FILENAME, token: 'slot-contender' },
          probeExitedHolder: true,
          waitTimeoutMs: 0
        })
      ).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
    } finally {
      slotHolder?.release()
    }
    holdOwner1.resolve()
    expect(await run1).toBe('owner1-done')
  })

  it('clears the mark and finishes the run when only the holder channel is lost while the owner lives', async () => {
    const remoteHome = makeTempDir('orca-ssh-holder-lost-')
    const lockDir = orcadActivationFenceLockDir(LINUX_HOST, remoteHome)
    const owner1 = createShSshTransport()
    const owner2 = createShSshTransport()
    const result = await withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        expect(readFileSync(join(lockDir, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe('held')
        owner1.dropHolderOnly()
        await vi.waitFor(
          () => expect(readFileSync(join(lockDir, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe(''),
          { timeout: 3_000 }
        )
        await expect(
          withStaleOrcadActivationRecoveryLock(
            { conn: owner2.conn, host: LINUX_HOST, remoteHome },
            async () => 'stolen'
          )
        ).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
        const out = await execOrcadRemote(
          { conn: owner1.conn, host: LINUX_HOST, remoteHome },
          'echo STILL_RUNNING'
        )
        return out.trim()
      },
      () => {
        throw new Error('owner1 should acquire lock')
      }
    )
    expect(result).toBe('STILL_RUNNING')
    expect(existsSync(lockDir)).toBe(false)
  })

  it('falls back to today rules on MaxSessions 1-2, non-concurrent, or no flock, and uses holder on MaxSessions 3', async () => {
    const runWithLimit = async (
      prefix: string,
      transport: ShTransportHandle,
      expectHeld: boolean,
      conn: OrcadHostTransport = transport.conn
    ) => {
      const remoteHome = makeTempDir(prefix)
      const lockDir = orcadActivationFenceLockDir(LINUX_HOST, remoteHome)
      const out = await withOrcadActivationLock(
        { conn, host: LINUX_HOST, remoteHome },
        async () => {
          const holderFile = join(lockDir, INSTALL_LOCK_HOLDER_FILENAME)
          expect(existsSync(holderFile) ? readFileSync(holderFile, 'utf8') : '').toBe(
            expectHeld ? 'held' : ''
          )
          expect(
            [...transport.openChannels].some((e) => e.command.includes('orca-install-lock-holder'))
          ).toBe(expectHeld)
          return (await execOrcadRemote({ conn, host: LINUX_HOST, remoteHome }, 'echo OK')).trim()
        },
        () => {
          throw new Error(`${prefix} should acquire lock`)
        }
      )
      expect(out).toBe('OK')
      await vi.waitFor(() => expect(transport.openChannels.size).toBe(0))
    }

    await runWithLimit('orca-ssh-max1-', createShSshTransport({ maxSessions: 1 }), false)
    await runWithLimit('orca-ssh-max2-', createShSshTransport({ maxSessions: 2 }), false)
    await runWithLimit('orca-ssh-max3-', createShSshTransport({ maxSessions: 3 }), true)

    const noConcurrent = createShSshTransport({ canRunConcurrentExecCommands: false })
    await runWithLimit('orca-ssh-no-concurrent-', noConcurrent, false)
    expect(noConcurrent.commands.some((c) => c.includes('orca-install-lock-holder'))).toBe(false)

    await runWithLimit(
      'orca-ssh-no-flock-',
      createShSshTransport({ env: { ...process.env, PATH: makePathWithoutFlock() } }),
      false
    )

    // System SSH with sharedLoginOnly fails closed with exit 255 instead of opening a second login.
    for (const limit of [1, 2]) {
      const base = createShSshTransport()
      const conn: OrcadHostTransport & { canRunConcurrentExecCommands(): boolean } = {
        ...base.conn,
        usesSystemSshTransport: () => true,
        exec: async (command, opts) =>
          base.conn.exec(
            base.openChannels.size >= limit
              ? `printf 'mux_client_request_session: session request failed: Session open refused by peer\\n' >&2; ${opts?.sharedLoginOnly ? 'exit 255' : command}`
              : command,
            opts
          )
      }
      await runWithLimit(`orca-ssh-sys-max${limit}-`, base, false, conn)
    }
  })

  it('uploads only changed files during an update on a two-session server', async () => {
    const root = makeTempDir('orca-ssh-update-max2-')
    const baseDir = join(root, '.orca-remote')
    const oldSlotDir = join(baseDir, 'orcad-1.0.0+aaaaaaaaaaaaaaaa')
    const newSlotDir = join(baseDir, 'orcad-1.0.1+bbbbbbbbbbbbbbbb')
    const localDir = join(root, 'local-orcad')
    const writeFiles = (dir: string, files: Record<string, string>) => {
      for (const [rel, body] of Object.entries(files)) {
        const full = join(dir, rel)
        mkdirSync(dirname(full), { recursive: true })
        writeFileSync(full, body, {
          mode: rel === 'orcad' || rel.startsWith('bin/') ? 0o755 : 0o644
        })
      }
    }
    const listFiles = (dir: string, prefix = ''): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name
        return entry.isDirectory() ? listFiles(join(dir, entry.name), rel) : [rel]
      })
    writeFiles(oldSlotDir, {
      orcad: '#!/bin/sh\necho old\n',
      'bin/sidecar': 'same-sidecar-bytes',
      'assets/unchanged.bin': 'same-asset-bytes',
      '.install-complete': ''
    })
    writeFiles(localDir, {
      orcad: '#!/bin/sh\necho new-version\n',
      'bin/sidecar': 'same-sidecar-bytes',
      'assets/unchanged.bin': 'same-asset-bytes',
      'assets/added.js': 'new-asset'
    })

    const uploadedBatches: string[][] = []
    const isCopyCommand = (command: string): boolean => command.includes('ORCA_COPIES_DONE')
    let transport!: ShTransportHandle
    transport = createShSshTransport({
      maxSessions: 2,
      onUploadDirectory: async (src, dst) => {
        if (transport.openChannels.size >= 2) {
          throw Object.assign(new Error('Channel open failure: open failed'), { reason: 2 })
        }
        expect(
          [...transport.openChannels].some((e) => e.command.includes('orca-install-lock-holder'))
        ).toBe(false)
        const slot: ChannelEntry = { command: 'sftp' }
        transport.openChannels.add(slot)
        try {
          const files = listFiles(src).sort()
          uploadedBatches.push(files)
          for (const file of files) {
            const destination = join(dst, file)
            mkdirSync(dirname(destination), { recursive: true })
            copyFileSync(join(src, file), destination)
          }
          // A fast upload deliberately cancels unfinished host copies.
          await vi.waitFor(() => {
            expect(transport.commands.some(isCopyCommand)).toBe(true)
            expect([...transport.openChannels].some(({ command }) => isCopyCommand(command))).toBe(
              false
            )
          })
        } finally {
          transport.openChannels.delete(slot)
        }
      }
    })

    const result = await installOrcadBundle(
      standaloneInstallOptions(transport.conn, localDir),
      '1.0.1+bbbbbbbbbbbbbbbb',
      newSlotDir
    )
    expect(result).toBe('uploaded')
    expect(uploadedBatches).toEqual([['assets/added.js', 'orcad']])
    expect(readFileSync(join(newSlotDir, 'assets/unchanged.bin'), 'utf8')).toBe('same-asset-bytes')
    expect(statSync(join(newSlotDir, 'bin/sidecar')).mode & 0o100).toBe(0o100)
  })

  it('reports the original connection error on SSH when the link drops before HOLDER_HELD, keeping WSL distro text', async () => {
    const makeDroppingTransport = () => {
      let dropped = false
      let base!: ShTransportHandle
      base = createShSshTransport({
        onChannelWrite: (command, chunk) => {
          if (command.includes('orca-install-lock-holder') && chunk.includes('mark')) {
            dropped = true
            base.dropHolderOnly()
            return false
          }
          return true
        }
      })
      const conn: OrcadHostTransport & { canRunConcurrentExecCommands(): boolean } = {
        ...base.conn,
        exec: async (command, opts) => {
          if (dropped) {
            throw new Error('SSH connection lost')
          }
          return base.conn.exec(command, opts)
        }
      }
      return conn
    }

    const sshHome = makeTempDir('orca-ssh-drop-before-held-')
    await expect(
      withOrcadActivationLock(
        { conn: makeDroppingTransport(), host: LINUX_HOST, remoteHome: sshHome },
        async () => 'unexpected',
        () => {
          throw new Error('should acquire lock')
        }
      )
    ).rejects.toThrow(/^SSH connection lost$/u)

    const wslRoot = makeTempDir('orca-wsl-drop-before-held-')
    const wslLock = join(wslRoot, '.install-lock')
    mkdirSync(wslLock, { recursive: true })
    writeFileSync(join(wslLock, ORCAD_FENCE_OWNER_FILENAME), 'wsl-owner')
    await expect(
      startInstallLockHolder(makeDroppingTransport(), wslLock, {
        fileName: ORCAD_FENCE_OWNER_FILENAME,
        token: 'wsl-owner'
      })
    ).rejects.toThrow(/distro/i)
  })

  it('stops a displaced run with OrcadFenceLostError without retrying readiness or preparing auth sock', async () => {
    const remoteHome = makeTempDir('orca-ssh-displaced-')
    const slotDir = join(remoteHome, 'orcad-1.0.0')
    const userDataDir = join(remoteHome, 'userdata')
    mkdirSync(slotDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })
    writeFileSync(join(slotDir, 'orcad.js'), 'setTimeout(() => {}, 30_000)\n')
    const lockDir = orcadActivationFenceLockDir(LINUX_HOST, remoteHome)
    const owner1 = createShSshTransport({ hasPersistentAgentForwarding: true })

    await withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        const commandsBefore = owner1.commands.length
        await expect(
          launchOrcadAndAwaitReadiness(
            {
              conn: owner1.conn,
              host: LINUX_HOST,
              remoteHome,
              readinessTimeoutMs: 60_000,
              onLaunchOwnership: (_ownership, pid) => {
                if (pid) {
                  pidsToKill.push(pid)
                }
                writeFileSync(join(lockDir, ORCAD_FENCE_OWNER_FILENAME), 'successor-token')
              }
            },
            {
              remoteInstallDir: slotDir,
              nodePath: process.execPath,
              fullVersion: '1.0.0',
              userDataDir,
              bindHost: '127.0.0.1',
              port: 0,
              activationRoot: dirname(lockDir)
            }
          )
        ).rejects.toBeInstanceOf(OrcadFenceLostError)
        const readinessWaits = owner1.commands
          .slice(commandsBefore)
          .filter((c) => c.includes('orcad_readiness_polls'))
        expect(readinessWaits).toHaveLength(1)
        expect(readinessWaits[0]).not.toContain(INSTALL_LOCK_HOLDER_FILENAME)

        await expect(
          prepareOrcadLaunchSshAuth(
            { conn: owner1.conn, host: LINUX_HOST },
            userDataDir,
            (t, cmd, timeoutMs) => {
              expect(timeoutMs).toBe(10_000)
              return execOrcadRemote(t, cmd, t.signal, undefined, false, true, timeoutMs)
            }
          )
        ).rejects.toBeInstanceOf(OrcadFenceLostError)
      },
      () => {
        throw new Error('owner1 should acquire lock')
      }
    )
  })

  it('starts the holder when login stdout prints text without a trailing newline', async () => {
    const remoteHome = makeTempDir('orca-ssh-banner-no-nl-')
    const lockDir = orcadActivationFenceLockDir(LINUX_HOST, remoteHome)
    const base = createShSshTransport()
    const conn: OrcadHostTransport = {
      ...base.conn,
      exec: (command, opts) => base.conn.exec(`printf 'welcome'; ${command}`, opts)
    }
    await withOrcadActivationLock(
      { conn, host: LINUX_HOST, remoteHome, signal: AbortSignal.timeout(2_000) },
      async () => {
        expect(readFileSync(join(lockDir, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe('held')
      },
      () => {
        throw new Error('should acquire lock')
      }
    )
    await vi.waitFor(() => expect(base.openChannels.size).toBe(0))
  })

  it('ignores a late probe channel close after waitFor(HOLDER_HELD) has started', async () => {
    const remoteHome = makeTempDir('orca-ssh-late-probe-close-')
    const lockDir = orcadActivationFenceLockDir(LINUX_HOST, remoteHome)
    let spareClose: (() => void) | null = null
    const markSent = Promise.withResolvers<void>()
    let base!: ShTransportHandle
    base = createShSshTransport({
      onChannelWrite: (command, chunk) => {
        if (command.includes('orca-install-lock-holder') && chunk.includes('mark')) {
          const holderEntry = [...base.openChannels].find((e) =>
            e.command.includes('orca-install-lock-holder')
          )
          queueMicrotask(() => {
            spareClose?.()
            holderEntry?.child?.stdin.write(chunk)
            markSent.resolve()
          })
          return false
        }
        return true
      }
    })
    const conn: OrcadHostTransport = {
      ...base.conn,
      exec: async (command, opts) => {
        const ch = await base.conn.exec(command, opts)
        if (command.includes('HOLDER_PROBE_READY')) {
          const realClose = ch.close.bind(ch)
          spareClose = () => {
            ch.emit('close', 0)
            realClose()
          }
          ch.close = () => {}
        }
        return ch
      }
    }
    let held: string | null = null
    const run = withOrcadActivationLock(
      { conn, host: LINUX_HOST, remoteHome },
      async () => {
        held = readFileSync(join(lockDir, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')
      },
      () => {
        throw new Error('should acquire lock')
      }
    )
    try {
      await markSent.promise
      await vi.waitFor(() => expect(held).toBe('held'), { timeout: 1_000 })
      await run
      await vi.waitFor(() => expect(base.openChannels.size).toBe(0))
    } finally {
      base.crash()
      await run.catch(() => {})
    }
  })
})
