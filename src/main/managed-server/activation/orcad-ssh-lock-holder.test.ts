// Real /bin/sh + real flock tests for Linux SSH install-lock and activation-lock holder recovery.
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import {
  chmodSync,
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
import { afterEach, describe, expect, it } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { captureOrcadStateSnapshotCommand } from '../host-state/orcad-state-snapshot'
import type { OrcadHostTransport } from '../install/orcad-host-transport'
import { installOrcadBundle } from '../install/orcad-remote-install'
import {
  execOrcadRemote,
  launchOrcadAndAwaitReadiness
} from '../install/orcad-remote-runtime-control'
import { prepareOrcadLaunchSshAuth } from '../install/orcad-ssh-auth-sock'
import { acquireInstallLock, RemoteInstallLockBusyError } from '../install/remote-install-lock'
import { startInstallLockHolder } from '../install/remote-install-lock-holder'
import { INSTALL_LOCK_HOLDER_FILENAME } from '../install/remote-install-lock-holder-commands'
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
  onClose?: () => void
): RemoteCommandChannel {
  const duplex = new Duplex({
    emitClose: false,
    read() {
      child.stdout.resume()
    },
    write(chunk: Buffer, _encoding, cb) {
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

type ShTransportOptions = {
  env?: NodeJS.ProcessEnv
  maxSessions?: number
  canRunConcurrentExecCommands?: boolean
  hasPersistentAgentForwarding?: boolean
  onUploadDirectory?: (localDir: string, remoteDir: string) => Promise<void>
}

type ShTransportHandle = {
  conn: OrcadHostTransport & { canRunConcurrentExecCommands(): boolean }
  openChannels: Set<{ child: ChildProcessWithoutNullStreams; command: string }>
  commands: string[]
  crash: (opts?: { keepOrphanedCommands?: boolean }) => void
  dropHolderOnly: () => void
}

function createShSshTransport(options: ShTransportOptions = {}): ShTransportHandle {
  const openChannels = new Set<{ child: ChildProcessWithoutNullStreams; command: string }>()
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
      const child = spawn('/bin/sh', ['-c', command], {
        env: options.env ?? process.env
      })
      children.push(child)
      const entry = { child, command }
      openChannels.add(entry)
      return wrapShChild(child, () => {
        openChannels.delete(entry)
      })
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
        if (!keepOrphanedCommands || isHolder) {
          entry.child.stdin.end()
          entry.child.kill('SIGKILL')
        }
      }
    },
    dropHolderOnly: () => {
      for (const entry of openChannels) {
        if (entry.command.includes('orca-install-lock-holder')) {
          entry.child.stdin.end()
          entry.child.kill('SIGKILL')
        }
      }
    }
  }
}

async function waitUntil(check: () => boolean, timeoutMs = 3_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) {
      return true
    }
    await new Promise((r) => setTimeout(r, 25))
  }
  return check()
}

/** Build a minimal PATH directory with standard POSIX utilities except `flock`. */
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

describe.skipIf(!hasFlock)('Linux SSH install-lock and activation-lock holder recovery', () => {
  it('takes over a dead owner activation lock within seconds on the first retry', async () => {
    const remoteHome = makeTempDir('orca-ssh-act-takeover-')
    const owner1 = createShSshTransport()
    const owner2 = createShSshTransport()
    let releaseOwner1Gate!: () => void
    let owner1Entered!: () => void
    const entered = new Promise<void>((resolve) => {
      owner1Entered = resolve
    })
    const holdOwner1 = new Promise<void>((resolve) => {
      releaseOwner1Gate = resolve
    })
    const run1 = withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        owner1Entered()
        await holdOwner1
      },
      () => {
        throw new Error('owner1 should acquire the activation lock')
      }
    )
    await entered
    owner1.crash()
    const startedAt = Date.now()
    const recovered = await withStaleOrcadActivationRecoveryLock(
      { conn: owner2.conn, host: LINUX_HOST, remoteHome },
      async () => 'recovered'
    )
    expect(recovered).toBe('recovered')
    expect(Date.now() - startedAt).toBeLessThan(12_000)
    releaseOwner1Gate()
    await run1.catch(() => {})
  }, 20_000)

  it('takes over a dead owner slot install lock within seconds on retry', async () => {
    const root = makeTempDir('orca-ssh-slot-takeover-')
    const localDir = join(root, 'local-orcad')
    const remoteDir = join(root, 'orcad-1.0.0')
    mkdirSync(localDir, { recursive: true })
    writeFileSync(join(localDir, 'orcad'), '#!/bin/sh\necho ok\n', { mode: 0o755 })
    let owner1Uploading!: () => void
    const uploading = new Promise<void>((resolve) => {
      owner1Uploading = resolve
    })
    let releaseUpload!: () => void
    const holdUpload = new Promise<void>((resolve) => {
      releaseUpload = resolve
    })
    const owner1 = createShSshTransport({
      onUploadDirectory: async () => {
        owner1Uploading()
        await holdUpload
        throw Object.assign(new Error('connection cut'), { sshChannelCloseConfirmed: false })
      }
    })
    const owner2 = createShSshTransport()
    const run1 = installOrcadBundle(
      {
        conn: owner1.conn,
        host: LINUX_HOST,
        localOrcadDir: localDir,
        target: 'linux-x64-glibc',
        requiredArtifacts: ['orcad'],
        skipExecutableChmod: true,
        nodeRuntimeArchive: async () => {
          throw new Error('standalone slot should not fetch node')
        }
      },
      '1.0.0',
      remoteDir
    )
    await uploading
    owner1.crash()
    const startedAt = Date.now()
    const result = await installOrcadBundle(
      {
        conn: owner2.conn,
        host: LINUX_HOST,
        localOrcadDir: localDir,
        target: 'linux-x64-glibc',
        requiredArtifacts: ['orcad'],
        skipExecutableChmod: true,
        nodeRuntimeArchive: async () => {
          throw new Error('standalone slot should not fetch node')
        },
        signal: AbortSignal.timeout(12_000)
      },
      '1.0.0',
      remoteDir
    )
    expect(result).toBe('uploaded')
    expect(Date.now() - startedAt).toBeLessThan(12_000)
    releaseUpload()
    await run1.catch(() => {})
  }, 20_000)

  it('does not overtake while a leftover state command still runs, then takes over once it ends', async () => {
    const remoteHome = makeTempDir('orca-ssh-state-straggler-')
    const userDataDir = join(remoteHome, 'userdata')
    const snapshotDir = join(remoteHome, 'snapshots', 'pre-1')
    const baseDir = join(remoteHome, '.orca-remote')
    mkdirSync(join(userDataDir, 'profiles'), { recursive: true })
    writeFileSync(join(userDataDir, 'profiles', 'state.json'), '{"v":1}')
    // Wrap tar so the real state-copy command stays alive ~2.5s after owner1 crashes.
    const slowBin = makeTempDir('orca-slow-tar-')
    const tarStartedFlag = join(slowBin, 'tar-started')
    const realTar = spawnSync('/bin/sh', ['-c', 'command -v tar'], {
      encoding: 'utf8'
    }).stdout.trim()
    writeFileSync(
      join(slowBin, 'tar'),
      `#!/bin/sh\n: > '${tarStartedFlag}'\nsleep 2.5\nexec '${realTar}' "$@"\n`
    )
    chmodSync(join(slowBin, 'tar'), 0o755)
    const owner1 = createShSshTransport({
      env: { ...process.env, PATH: `${slowBin}:${process.env.PATH ?? '/usr/bin:/bin'}` }
    })
    const owner2 = createShSshTransport()
    let releaseOwner1!: () => void
    const holdOwner1 = new Promise<void>((resolve) => {
      releaseOwner1 = resolve
    })
    let stateCopyDone!: () => void
    const copyFinished = new Promise<void>((resolve) => {
      stateCopyDone = resolve
    })
    const run1 = withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        const cmd = captureOrcadStateSnapshotCommand(LINUX_HOST, userDataDir, snapshotDir, baseDir)
        void execOrcadRemote({ conn: owner1.conn, host: LINUX_HOST, remoteHome }, cmd).finally(
          stateCopyDone
        )
        await holdOwner1
      },
      () => {
        throw new Error('owner1 should acquire lock')
      }
    )
    expect(await waitUntil(() => existsSync(tarStartedFlag), 5_000)).toBe(true)
    // Owner1 dies (holder exits), but the orphaned state-copy process keeps running on the host.
    owner1.crash({ keepOrphanedCommands: true })
    // Immediate retry must fail at once while tar still holds fd 7.
    const refusedAt = Date.now()
    await expect(
      withStaleOrcadActivationRecoveryLock(
        { conn: owner2.conn, host: LINUX_HOST, remoteHome },
        async () => 'too-early'
      )
    ).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
    expect(Date.now() - refusedAt).toBeLessThan(2_000)

    // Once the leftover state command finishes, recovery takes over within seconds.
    await copyFinished
    const startedAt = Date.now()
    const recovered = await withStaleOrcadActivationRecoveryLock(
      { conn: owner2.conn, host: LINUX_HOST, remoteHome },
      async () => 'recovered-after-tar'
    )
    expect(recovered).toBe('recovered-after-tar')
    expect(Date.now() - startedAt).toBeLessThan(12_000)
    releaseOwner1()
    await run1.catch(() => {})
  }, 25_000)

  it('refuses a second run at once while a live holder owns the lock', async () => {
    const remoteHome = makeTempDir('orca-ssh-live-holder-')
    const owner1 = createShSshTransport()
    const owner2 = createShSshTransport()
    let releaseOwner1!: () => void
    let owner1Entered!: () => void
    const entered = new Promise<void>((resolve) => {
      owner1Entered = resolve
    })
    const holdOwner1 = new Promise<void>((resolve) => {
      releaseOwner1 = resolve
    })
    const run1 = withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        owner1Entered()
        await holdOwner1
        return 'owner1-done'
      },
      () => {
        throw new Error('owner1 should acquire lock')
      }
    )
    await entered
    // Activation recovery fails at once (0ms wait) when holder is alive.
    const startedAt = Date.now()
    await expect(
      withStaleOrcadActivationRecoveryLock(
        { conn: owner2.conn, host: LINUX_HOST, remoteHome },
        async () => 'stolen'
      )
    ).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
    expect(Date.now() - startedAt).toBeLessThan(2_000)

    // Slot-style acquireInstallLock with probeExitedHolder also never overtakes a live holder.
    const slotDir = makeTempDir('orca-ssh-live-slot-')
    const slotOwner = { fileName: ORCAD_FENCE_OWNER_FILENAME, token: 'slot-live' }
    await acquireInstallLock(owner1.conn, slotDir, LINUX_HOST, { owner: slotOwner })
    const { startSshInstallLockHolder } = await import('../install/remote-install-lock-holder')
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
          waitTimeoutMs: 5_500
        })
      ).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
    } finally {
      slotHolder?.release()
    }
    releaseOwner1()
    expect(await run1).toBe('owner1-done')
  }, 20_000)

  it('clears the mark and finishes the run when only the holder channel is lost while the owner lives', async () => {
    const remoteHome = makeTempDir('orca-ssh-holder-lost-')
    const lockDir = orcadActivationFenceLockDir(LINUX_HOST, remoteHome)
    const owner1 = createShSshTransport()
    const owner2 = createShSshTransport()
    const result = await withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        expect(readFileSync(join(lockDir, INSTALL_LOCK_HOLDER_FILENAME), 'utf8')).toBe('held')
        // Drop only the holder channel; owner1 stays alive and connected.
        owner1.dropHolderOnly()
        expect(
          await waitUntil(
            () => readFileSync(join(lockDir, INSTALL_LOCK_HOLDER_FILENAME), 'utf8') === ''
          )
        ).toBe(true)
        // Contender cannot overtake an unmarked lock.
        await expect(
          withStaleOrcadActivationRecoveryLock(
            { conn: owner2.conn, host: LINUX_HOST, remoteHome },
            async () => 'stolen'
          )
        ).rejects.toBeInstanceOf(RemoteInstallLockBusyError)
        // Live owner's subsequent fenced command still runs and the run completes cleanly.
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
  }, 15_000)

  it('falls back to today rules when a second channel is refused, concurrent exec is disabled, or flock is absent', async () => {
    // 1. MaxSessions 1: second channel refused before marking.
    const home1 = makeTempDir('orca-ssh-maxsessions-1-')
    const lockDir1 = orcadActivationFenceLockDir(LINUX_HOST, home1)
    const maxOne = createShSshTransport({ maxSessions: 1 })
    const res1 = await withOrcadActivationLock(
      { conn: maxOne.conn, host: LINUX_HOST, remoteHome: home1 },
      async () => {
        const holderFile = join(lockDir1, INSTALL_LOCK_HOLDER_FILENAME)
        expect(existsSync(holderFile) ? readFileSync(holderFile, 'utf8') : '').toBe('')
        return (
          await execOrcadRemote(
            { conn: maxOne.conn, host: LINUX_HOST, remoteHome: home1 },
            'echo OK1'
          )
        ).trim()
      },
      () => {
        throw new Error('maxSessions=1 should acquire lock')
      }
    )
    expect(res1).toBe('OK1')

    // 2. canRunConcurrentExecCommands() === false: never opens a holder channel.
    const home2 = makeTempDir('orca-ssh-no-concurrent-')
    const noConcurrent = createShSshTransport({ canRunConcurrentExecCommands: false })
    const res2 = await withOrcadActivationLock(
      { conn: noConcurrent.conn, host: LINUX_HOST, remoteHome: home2 },
      async () =>
        (
          await execOrcadRemote(
            { conn: noConcurrent.conn, host: LINUX_HOST, remoteHome: home2 },
            'echo OK2'
          )
        ).trim(),
      () => {
        throw new Error('noConcurrent should acquire lock')
      }
    )
    expect(res2).toBe('OK2')
    expect(noConcurrent.commands.some((c) => c.includes('orca-install-lock-holder'))).toBe(false)

    // 3. No flock on server: holder exits unmarked and today's rules apply.
    const home3 = makeTempDir('orca-ssh-no-flock-')
    const lockDir3 = orcadActivationFenceLockDir(LINUX_HOST, home3)
    const noFlock = createShSshTransport({
      env: { ...process.env, PATH: makePathWithoutFlock() }
    })
    const res3 = await withOrcadActivationLock(
      { conn: noFlock.conn, host: LINUX_HOST, remoteHome: home3 },
      async () => {
        expect(existsSync(join(lockDir3, INSTALL_LOCK_HOLDER_FILENAME))).toBe(false)
        return (
          await execOrcadRemote(
            { conn: noFlock.conn, host: LINUX_HOST, remoteHome: home3 },
            'echo OK3'
          )
        ).trim()
      },
      () => {
        throw new Error('noFlock should acquire lock')
      }
    )
    expect(res3).toBe('OK3')
  }, 15_000)

  it('treats a system ssh shared-session refusal hidden behind a second login as a refusal', async () => {
    const remoteHome = makeTempDir('orca-ssh-sys-max1-')
    const lockDir = orcadActivationFenceLockDir(LINUX_HOST, remoteHome)
    const base = createShSshTransport()
    const conn: OrcadHostTransport & { canRunConcurrentExecCommands(): boolean } = {
      ...base.conn,
      usesSystemSshTransport: () => true,
      exec: async (command, opts) => {
        // System ssh with MaxSessions 1 refuses the shared session on stderr, then opens a second login and exits 0.
        const cmd =
          base.openChannels.size > 0
            ? `printf 'mux_client_request_session: session request failed: Session open refused by peer\\n' >&2; ${command}`
            : command
        return base.conn.exec(cmd, opts)
      }
    }
    const result = await withOrcadActivationLock(
      { conn, host: LINUX_HOST, remoteHome },
      async () => {
        const holderFile = join(lockDir, INSTALL_LOCK_HOLDER_FILENAME)
        expect(existsSync(holderFile) ? readFileSync(holderFile, 'utf8') : '').toBe('')
        expect(
          [...base.openChannels].some((e) => e.command.includes('orca-install-lock-holder'))
        ).toBe(false)
        return (await execOrcadRemote({ conn, host: LINUX_HOST, remoteHome }, 'echo OK')).trim()
      },
      () => {
        throw new Error('should acquire lock')
      }
    )
    expect(result).toBe('OK')
  }, 15_000)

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
    let transport!: ShTransportHandle
    transport = createShSshTransport({
      maxSessions: 2,
      onUploadDirectory: async (src, dst) => {
        if (transport.openChannels.size >= 2) {
          throw Object.assign(new Error('Channel open failure: open failed'), { reason: 2 })
        }
        const slot = { child: null as unknown as ChildProcessWithoutNullStreams, command: 'sftp' }
        transport.openChannels.add(slot)
        try {
          uploadedBatches.push(listFiles(src).sort())
          await new Promise((r) => setTimeout(r, 50))
          mkdirSync(dst, { recursive: true })
          cpSync(src, dst, { recursive: true })
        } finally {
          transport.openChannels.delete(slot)
        }
      }
    })

    const result = await installOrcadBundle(
      {
        conn: transport.conn,
        host: LINUX_HOST,
        localOrcadDir: localDir,
        target: 'linux-x64-glibc',
        requiredArtifacts: ['orcad'],
        skipExecutableChmod: true,
        nodeRuntimeArchive: async () => {
          throw new Error('standalone slot should not fetch node')
        }
      },
      '1.0.1+bbbbbbbbbbbbbbbb',
      newSlotDir
    )
    expect(result).toBe('uploaded')
    expect(uploadedBatches).toEqual([['assets/added.js', 'orcad']])
    expect(readFileSync(join(newSlotDir, 'assets/unchanged.bin'), 'utf8')).toBe('same-asset-bytes')
    expect(statSync(join(newSlotDir, 'bin/sidecar')).mode & 0o100).toBe(0o100)
  }, 15_000)

  it('reports the original connection error on SSH when the link drops before HOLDER_HELD, keeping WSL distro text', async () => {
    const makeDroppingTransport = () => {
      const base = createShSshTransport()
      let dropped = false
      const conn: OrcadHostTransport & { canRunConcurrentExecCommands(): boolean } = {
        ...base.conn,
        exec: async (command, opts) => {
          if (dropped) {
            throw new Error('SSH connection lost')
          }
          const channel = await base.conn.exec(command, opts)
          if (command.includes('orca-install-lock-holder')) {
            const origWrite = channel.write.bind(channel)
            channel.write = ((chunk: unknown, ...rest: unknown[]) => {
              if (String(chunk).includes('mark')) {
                dropped = true
                base.dropHolderOnly()
                return true
              }
              return origWrite(chunk as string, ...(rest as []))
            }) as typeof channel.write
          }
          return channel
        }
      }
      return conn
    }

    // SSH path reports the original connection error, never WSL "distro" wording.
    const sshHome = makeTempDir('orca-ssh-drop-before-held-')
    const sshErr = await withOrcadActivationLock(
      { conn: makeDroppingTransport(), host: LINUX_HOST, remoteHome: sshHome },
      async () => 'unexpected',
      () => {
        throw new Error('should acquire lock')
      }
    ).catch((error: unknown) => error)
    expect(sshErr).toBeInstanceOf(Error)
    expect((sshErr as Error).message).toBe('SSH connection lost')
    expect((sshErr as Error).message).not.toMatch(/distro/i)

    // WSL path (no SSH option) keeps InstallLockUnmarkError with its distro wording.
    const wslRoot = makeTempDir('orca-wsl-drop-before-held-')
    const wslLock = join(wslRoot, '.install-lock')
    mkdirSync(wslLock, { recursive: true })
    writeFileSync(join(wslLock, ORCAD_FENCE_OWNER_FILENAME), 'wsl-owner')
    const wslErr = await startInstallLockHolder(makeDroppingTransport(), wslLock, {
      fileName: ORCAD_FENCE_OWNER_FILENAME,
      token: 'wsl-owner'
    }).catch((error: unknown) => error)
    expect(wslErr).toBeInstanceOf(Error)
    expect((wslErr as Error).message).toMatch(/distro/i)
  }, 15_000)

  it('stops a displaced run with OrcadFenceLostError without retrying readiness or preparing auth sock', async () => {
    const remoteHome = makeTempDir('orca-ssh-displaced-')
    const slotDir = join(remoteHome, 'orcad-1.0.0')
    const userDataDir = join(remoteHome, 'userdata')
    mkdirSync(slotDir, { recursive: true })
    mkdirSync(userDataDir, { recursive: true })
    // Server that never prints readiness so the readiness loop must stop on displacement, not readiness.
    writeFileSync(join(slotDir, 'orcad.js'), 'setTimeout(() => {}, 30_000)\n')
    const lockDir = orcadActivationFenceLockDir(LINUX_HOST, remoteHome)
    const owner1 = createShSshTransport({ hasPersistentAgentForwarding: true })

    await withOrcadActivationLock(
      { conn: owner1.conn, host: LINUX_HOST, remoteHome },
      async () => {
        // Displace the lock right before launchOrcadAndAwaitReadiness enters readiness wait.
        const readinessStartedAt = Date.now()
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
                // Replace the fence owner token right after spawn so the first readiness wait sees displacement.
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
        expect(Date.now() - readinessStartedAt).toBeLessThan(5_000)
        // Only one readiness wait ran (did not retry to the 60s deadline).
        const readinessWaits = owner1.commands
          .slice(commandsBefore)
          .filter((c) => c.includes('orcad_readiness_polls'))
        expect(readinessWaits).toHaveLength(1)
        // Readiness wait must use token-only guard (no fd 7 flock).
        expect(readinessWaits[0]).not.toContain(INSTALL_LOCK_HOLDER_FILENAME)

        // Sign-in socket preparation also goes through the fence with its 10 s limit and stops on displacement.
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

    // Also verify readiness wait never holds fd 7 if owner1 crashes mid-readiness-wait:
    // retry takes over in seconds while the orphaned readiness wait is still running.
    const remoteHome2 = makeTempDir('orca-ssh-cut-readiness-')
    const slotDir2 = join(remoteHome2, 'orcad-1.0.0')
    const userDataDir2 = join(remoteHome2, 'userdata')
    mkdirSync(slotDir2, { recursive: true })
    mkdirSync(userDataDir2, { recursive: true })
    writeFileSync(join(slotDir2, 'orcad.js'), 'setTimeout(() => {}, 30_000)\n')
    const cutOwner = createShSshTransport()
    const retryOwner = createShSshTransport()
    let releaseCut!: () => void
    const holdCut = new Promise<void>((resolve) => {
      releaseCut = resolve
    })
    const runCut = withOrcadActivationLock(
      { conn: cutOwner.conn, host: LINUX_HOST, remoteHome: remoteHome2 },
      async () => {
        void launchOrcadAndAwaitReadiness(
          {
            conn: cutOwner.conn,
            host: LINUX_HOST,
            remoteHome: remoteHome2,
            readinessTimeoutMs: 20_000,
            onLaunchOwnership: (_ownership, pid) => {
              if (pid) {
                pidsToKill.push(pid)
              }
            }
          },
          {
            remoteInstallDir: slotDir2,
            nodePath: process.execPath,
            fullVersion: '1.0.0',
            userDataDir: userDataDir2,
            bindHost: '127.0.0.1',
            port: 0,
            activationRoot: dirname(orcadActivationFenceLockDir(LINUX_HOST, remoteHome2))
          }
        ).catch(() => {})
        await holdCut
      },
      () => {
        throw new Error('cutOwner should acquire lock')
      }
    )
    expect(
      await waitUntil(
        () => cutOwner.commands.some((c) => c.includes('orcad_readiness_polls')),
        5_000
      )
    ).toBe(true)
    // Crash owner while orphaned 20s readiness wait is still running on the host!
    cutOwner.crash({ keepOrphanedCommands: true })
    const startedAt = Date.now()
    const recovered = await withStaleOrcadActivationRecoveryLock(
      { conn: retryOwner.conn, host: LINUX_HOST, remoteHome: remoteHome2 },
      async () => 'recovered-during-readiness-wait'
    )
    expect(recovered).toBe('recovered-during-readiness-wait')
    expect(Date.now() - startedAt).toBeLessThan(12_000)
    releaseCut()
    await runCut.catch(() => {})
  }, 25_000)
})
