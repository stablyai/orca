import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { OrcadActivationRecord } from '../../../../main/managed-server/activation/orcad-activation-record'
import { execOrcadStateMutationOr } from '../../../../main/managed-server/host-state/orcad-state-mutation-exec'
import {
  captureOrcadStateSnapshotCommand,
  parseOrcadSnapshotCapture
} from '../../../../main/managed-server/host-state/orcad-state-snapshot'
import type { OrcadHostTransport } from '../../../../main/managed-server/install/orcad-host-transport'
import { createLocalOrcadHostTransport } from '../../../../main/managed-server/install/orcad-local-host-transport'
import { orcadRemoteBaseDir } from '../../../../main/managed-server/install/orcad-remote-windows-node'
import { getRemoteHostPlatform } from '../../../../main/ssh/remote-host/ssh-remote-platform'
import { RELAY_INSTALL_LOCK_NAME } from '../../../../shared/remote-runtime/relay/relay-install-lock-name'
import {
  ORCAD_TARBALL_CORE_ARTIFACTS,
  parseOrcadServerTarballManifest
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { reexecSupervisorIntoSlot } from './serve-orcad-slot-reexec'
import { selectSupervisedOrcadBoot } from './serve-orcad-slot-selection'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const HOST = getRemoteHostPlatform('linux-x64')
const NODE_SHA = 'a'.repeat(64)
const ACTIVE = '0.1.0+bbbbbbbbbbbb'
const PREVIOUS = '0.1.0+aaaaaaaaaaaa'
const SNAPSHOT = 'before-0.1.0-bbbbbbbbbbbb'
const PROFILE_MEMBER = 'orca-data.json'

/** Records every host command so a test can prove which work a boot did. */
function recordingTransport(commands: string[], fail?: (command: string) => boolean) {
  type Exec = OrcadHostTransport['exec']
  const record =
    (run: Exec): Exec =>
    (command, options) => {
      commands.push(command)
      return fail?.(command)
        ? Promise.reject(new Error('injected host command failure'))
        : run(command, options)
    }
  const wrap = (conn: OrcadHostTransport): OrcadHostTransport => ({
    ...conn,
    exec: record((command, options) => conn.exec(command, options)),
    ...(conn.execWithClosedStdin
      ? {
          execWithClosedStdin: record((command, options) =>
            conn.execWithClosedStdin!(command, options)
          )
        }
      : {}),
    ...(conn.withCommandFence
      ? { withCommandFence: (fence: string) => wrap(conn.withCommandFence!(fence)) }
      : {})
  })
  return wrap(createLocalOrcadHostTransport())
}

async function installSlot(userDataPath: string, version: string): Promise<string> {
  const slotDir = join(userDataPath, '.orca-remote', `orcad-${version}`)
  await mkdir(join(slotDir, 'out', 'cli'), { recursive: true })
  for (const artifact of ORCAD_TARBALL_CORE_ARTIFACTS) {
    await writeFile(
      join(slotDir, artifact),
      artifact === '.runtime-node' ? `${NODE_SHA}\n` : `// ${version} ${artifact}\n`
    )
  }
  await writeFile(join(slotDir, '.install-complete'), '')
  return slotDir
}

async function createProfile(options: { baseAppVersion?: string; versionFile?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-boot-selection-'))
  tempDirs.push(root)
  const appRoot = join(root, 'orca-server')
  const userDataPath = join(root, 'profile')
  await mkdir(join(appRoot, 'orcad'), { recursive: true })
  await mkdir(join(appRoot, 'bin'), { recursive: true })
  await writeFile(
    join(appRoot, 'VERSION'),
    options.versionFile ??
      `orca ${options.baseAppVersion ?? '1.4.290'}\norcad 0.1.0+111111111111\nnode 22.14.0\ntarget linux-x64-glibc\n`
  )
  await writeFile(join(appRoot, 'bin', 'orca-ide'), '#!/bin/sh\n')
  // A whole base build: every file it needs to run, its launcher, and its own pinned Node.
  for (const artifact of ORCAD_TARBALL_CORE_ARTIFACTS) {
    await mkdir(join(appRoot, 'orcad', artifact, '..'), { recursive: true })
    await writeFile(
      join(appRoot, 'orcad', artifact),
      artifact === '.runtime-node' ? `${NODE_SHA}\n` : '// base launcher\n'
    )
  }
  const baseRuntime = join(appRoot, 'runtimes', `node-${NODE_SHA}`, 'bin', 'node')
  await mkdir(join(baseRuntime, '..'), { recursive: true })
  await writeFile(baseRuntime, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
  await chmod(baseRuntime, 0o755)
  const runtime = join(userDataPath, '.orca-remote', 'runtimes', `node-${NODE_SHA}`, 'bin', 'node')
  await mkdir(join(runtime, '..'), { recursive: true })
  // The owner probe runs real JavaScript through the slot's pinned runtime.
  await writeFile(runtime, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
  await chmod(runtime, 0o755)
  await writeFile(join(userDataPath, PROFILE_MEMBER), '{"state":"before-update"}\n')
  const commands: string[] = []
  const conn = recordingTransport(commands)
  const target = { conn, host: HOST, remoteHome: userDataPath }
  const snapshotDir = join(userDataPath, '.orca-remote', 'orcad-state-snapshots', SNAPSHOT)
  const captured = await execOrcadStateMutationOr(
    target,
    captureOrcadStateSnapshotCommand(
      HOST,
      userDataPath,
      snapshotDir,
      orcadRemoteBaseDir(HOST, userDataPath)
    )
  )
  expect(parseOrcadSnapshotCapture(captured)).toBe('captured')
  const activeDir = await installSlot(userDataPath, ACTIVE)
  const previousDir = await installSlot(userDataPath, PREVIOUS)
  const recordPath = join(userDataPath, '.orca-remote', 'orcad-active.json')
  const writeRecord = (record: Partial<OrcadActivationRecord>): Promise<void> =>
    writeFile(
      recordPath,
      JSON.stringify({
        schemaVersion: 1,
        active: ACTIVE,
        previous: PREVIOUS,
        activatedAt: '2026-11-30T00:00:00.000Z',
        snapshot: {
          dirName: SNAPSHOT,
          takenBeforeVersion: ACTIVE,
          readableByVersion: PREVIOUS,
          takenAt: '2026-11-30T00:00:00.000Z'
        },
        activeAppVersion: '1.4.300',
        previousAppVersion: '1.4.295',
        ...record
      })
    )
  await writeRecord({})
  commands.length = 0
  return {
    appRoot,
    userDataPath,
    conn,
    commands,
    runtime,
    activeDir,
    previousDir,
    snapshotDir,
    recordPath,
    writeRecord,
    select: (transport: OrcadHostTransport = conn) =>
      selectSupervisedOrcadBoot({ appRoot, userDataPath, conn: transport, host: HOST }),
    baseHashCommands: () =>
      commands.filter((command) => command.includes(join(appRoot, 'orcad', 'orcad.js')))
  }
}

describe('standalone server tarball manifest', () => {
  it('classifies Node and standalone Bun tarballs and rejects ambiguous files', () => {
    expect(
      parseOrcadServerTarballManifest(
        'orca 1.4.300\norcad 0.1.0+abcdef123456\nnode 22.14.0\ntarget linux-x64-glibc\n'
      )
    ).toEqual({
      runtime: 'node',
      appVersion: '1.4.300',
      orcadVersion: '0.1.0+abcdef123456',
      nodeVersion: '22.14.0',
      target: 'linux-x64-glibc'
    })
    expect(
      parseOrcadServerTarballManifest(
        'orca 1.4.300\norcad 0.1.0+abcdef123456\nruntime standalone-bun\ntarget linux-arm64-glibc\n'
      )
    ).toEqual({
      runtime: 'standalone-bun',
      appVersion: '1.4.300',
      orcadVersion: '0.1.0+abcdef123456',
      target: 'linux-arm64-glibc'
    })
    expect(parseOrcadServerTarballManifest('orca 1.4.300\norcad 0.1.0+abcdef123456\n')).toBeNull()
    expect(
      parseOrcadServerTarballManifest(
        'orca 1.4.300\norca 1.4.200\norcad 0.1.0+abcdef123456\nnode 22.14.0\ntarget linux-x64-glibc\n'
      )
    ).toBeNull()
    expect(
      parseOrcadServerTarballManifest(
        'orca 1.4.300\norcad 0.1.0+abcdef123456\nruntime something-else\ntarget linux-x64-glibc\n'
      )
    ).toBeNull()
  })
})

describe.skipIf(process.platform === 'win32')('supervised standalone boot selection', () => {
  it('boots the committed slot without hashing the base launcher', async () => {
    const profile = await createProfile()
    const boot = await profile.select()
    expect(boot).toMatchObject({
      kind: 'active',
      slot: { version: ACTIVE, runtime: profile.runtime, appVersion: '1.4.300' }
    })
    expect(profile.baseHashCommands()).toEqual([])
  })

  it('keeps a standalone Bun tarball on its manual path', async () => {
    const profile = await createProfile({
      versionFile:
        'orca 1.4.290\norcad 0.1.0+111111111111\nruntime standalone-bun\ntarget linux-x64-glibc\n'
    })
    expect(await profile.select()).toEqual({ kind: 'base', reason: 'standalone-bun' })
    expect(profile.commands).toEqual([])
  })

  it('lets a strictly newer manual base tarball outrank the committed slot', async () => {
    const profile = await createProfile({ baseAppVersion: '1.4.301' })
    expect(await profile.select()).toEqual({ kind: 'base', reason: 'newer-base' })
    const equal = await createProfile({ baseAppVersion: '1.4.300' })
    expect(await equal.select()).toMatchObject({ kind: 'active' })
  })

  it('rolls back to the exact previous slot when the pinned Node is gone and state is unchanged', async () => {
    const profile = await createProfile()
    // The previous slot pins the same runtime, so give the active slot one that no longer exists.
    await writeFile(join(profile.activeDir, '.runtime-node'), `${'b'.repeat(64)}\n`)
    const boot = await profile.select()
    expect(boot).toMatchObject({
      kind: 'active',
      slot: { version: PREVIOUS, appVersion: '1.4.295' }
    })
    const record = JSON.parse(await readFile(profile.recordPath, 'utf8'))
    expect(record).toMatchObject({
      active: PREVIOUS,
      previous: null,
      snapshot: null,
      rolledBackFrom: ACTIVE
    })
    expect(profile.baseHashCommands()).toEqual([])
    // The fence and any journal are gone, so the next boot is an ordinary one.
    expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: PREVIOUS } })
  })

  it('refuses to start anything when a slot file is missing and state changed since the snapshot', async () => {
    const profile = await createProfile()
    await rm(join(profile.activeDir, 'orcad-server.js'))
    await writeFile(join(profile.userDataPath, PROFILE_MEMBER), '{"state":"written-by-update"}\n')
    const recordBefore = await readFile(profile.recordPath, 'utf8')
    const boot = await profile.select()
    expect(boot).toMatchObject({
      kind: 'blocked',
      code: 'orcad_recovery_changed_state',
      slot: ACTIVE,
      retry: false
    })
    expect(boot.kind === 'blocked' && boot.diagnostic).toContain(ACTIVE)
    expect(boot.kind === 'blocked' && boot.diagnostic).toContain(SNAPSHOT)
    expect(await readFile(profile.recordPath, 'utf8')).toBe(recordBefore)
    await expect(stat(join(profile.snapshotDir, 'state.tar'))).resolves.toBeTruthy()
  })

  it('never treats an unreadable activation record as no active slot', async () => {
    const profile = await createProfile()
    await writeFile(profile.recordPath, '{"schemaVersion":2,"active":"0.1.0+cccccccccccc"}')
    expect(await profile.select()).toMatchObject({
      kind: 'blocked',
      code: 'orcad_boot_record_unreadable'
    })
  })

  it('rolls back to the base tarball only against its recorded identity', async () => {
    const baseHash = createHash('sha256').update('// base launcher\n').digest('hex').slice(0, 16)
    const legacy = await createProfile()
    await rm(join(legacy.activeDir, 'daemon-entry.js'))
    await legacy.writeRecord({ previous: null })
    expect(await legacy.select()).toMatchObject({
      kind: 'blocked',
      code: 'orcad_boot_rollback_no_safe_predecessor',
      slot: ACTIVE
    })

    const replaced = await createProfile()
    await rm(join(replaced.activeDir, 'daemon-entry.js'))
    await replaced.writeRecord({
      previous: null,
      previousBase: { orcadVersion: '0.1.0+111111111111', buildHash: '0'.repeat(16) }
    })
    expect(await replaced.select()).toMatchObject({
      kind: 'blocked',
      code: 'orcad_boot_rollback_no_safe_predecessor'
    })

    const exact = await createProfile()
    await rm(join(exact.activeDir, 'daemon-entry.js'))
    await exact.writeRecord({
      previous: null,
      previousBase: { orcadVersion: '0.1.0+111111111111', buildHash: baseHash }
    })
    expect(await exact.select()).toEqual({ kind: 'base', reason: 'rolled-back' })
    // Proves the recorder sees the hash when a rollback to the base genuinely needs it.
    expect(exact.baseHashCommands()).toHaveLength(1)
    expect(JSON.parse(await readFile(exact.recordPath, 'utf8'))).toMatchObject({
      active: null,
      rolledBackFrom: ACTIVE
    })
    expect(await exact.select()).toEqual({ kind: 'base', reason: 'no-active-slot' })
  })

  it('does not roll back to a base tarball that can no longer run', async () => {
    const baseHash = createHash('sha256').update('// base launcher\n').digest('hex').slice(0, 16)
    for (const lost of ['orcad/orcad-server.js', 'orcad/daemon-entry.js', 'runtimes', 'dir']) {
      const profile = await createProfile()
      await rm(join(profile.activeDir, 'daemon-entry.js'))
      await profile.writeRecord({
        previous: null,
        previousBase: { orcadVersion: '0.1.0+111111111111', buildHash: baseHash }
      })
      // Launcher and VERSION still match the recorded identity.
      const path = join(profile.appRoot, lost === 'dir' ? 'orcad/orcad-server.js' : lost)
      await rm(path, { recursive: true })
      if (lost === 'dir') {
        await mkdir(path)
      }
      const recordBefore = await readFile(profile.recordPath, 'utf8')
      expect(await profile.select(), lost).toMatchObject({
        kind: 'blocked',
        code: 'orcad_boot_rollback_no_safe_predecessor',
        slot: ACTIVE
      })
      expect(await readFile(profile.recordPath, 'utf8')).toBe(recordBefore)
      await expect(stat(join(profile.snapshotDir, 'state.tar'))).resolves.toBeTruthy()
    }
  })

  it('refuses a damaged activation record instead of reading it as nothing active', async () => {
    const v1 = (active: string): string =>
      `{"schemaVersion":1,${active}"previous":"${PREVIOUS}","activatedAt":null,"snapshot":null}`
    const damage = ['', '  \n', v1(''), v1('"active":7,'), v1('"active":"",'), v1('"active":" ",')]
    for (const damaged of damage) {
      const profile = await createProfile()
      await writeFile(profile.recordPath, damaged)
      const boot = await profile.select()
      expect(boot, JSON.stringify(damaged)).toMatchObject({
        kind: 'blocked',
        code: 'orcad_boot_record_unreadable',
        retry: false
      })
      expect(boot.kind === 'blocked' && boot.diagnostic).toContain(profile.recordPath)
      expect(await readFile(profile.recordPath, 'utf8')).toBe(damaged)
      await expect(stat(join(profile.snapshotDir, 'state.tar'))).resolves.toBeTruthy()
    }
    // An interrupted update's recovery must not commit over a damaged record.
    const interrupted = await createProfile()
    await writeFile(interrupted.recordPath, v1('"active":7,'))
    const journal = join(interrupted.userDataPath, '.orca-remote', '.orcad-activation-transaction')
    await mkdir(journal, { recursive: true })
    await writeFile(join(journal, 'transaction.json'), '{"operation":"activate"}')
    expect(await interrupted.select()).toMatchObject({ code: 'orcad_boot_record_unreadable' })
    expect(await readFile(interrupted.recordPath, 'utf8')).toBe(v1('"active":7,'))
    expect(interrupted.commands.some((command) => command.includes('transaction.json'))).toBe(false)

    const absent = await createProfile()
    await rm(absent.recordPath)
    expect(await absent.select()).toEqual({ kind: 'base', reason: 'no-active-slot' })
    const inactive = await createProfile()
    await writeFile(inactive.recordPath, v1('"active":null,'))
    expect(await inactive.select()).toEqual({ kind: 'base', reason: 'no-active-slot' })
  })

  it('does not roll back while another process owns the profile', async () => {
    const profile = await createProfile()
    await rm(join(profile.activeDir, 'orcad-server.js'))
    await writeFile(join(profile.userDataPath, 'orcad.lock'), JSON.stringify({ pid: process.pid }))
    const recordBefore = await readFile(profile.recordPath, 'utf8')
    expect(await profile.select()).toMatchObject({
      kind: 'blocked',
      code: 'orcad_initial_runtime_live',
      retry: true
    })
    expect(await readFile(profile.recordPath, 'utf8')).toBe(recordBefore)
  })

  it('retries a rollback whose record write was interrupted', async () => {
    const profile = await createProfile()
    await rm(join(profile.activeDir, 'orcad-server.js'))
    const recordBefore = await readFile(profile.recordPath, 'utf8')
    let compared = false
    const interrupted = recordingTransport([], (command) => {
      // The record write is the first command naming the record after the state comparison.
      compared ||= command.includes(SNAPSHOT)
      return compared && command.includes('orcad-active.json') && /\bmv\b/u.test(command)
    })
    expect(await profile.select(interrupted)).toMatchObject({ kind: 'blocked', slot: ACTIVE })
    expect(await readFile(profile.recordPath, 'utf8')).toBe(recordBefore)
    expect(await profile.select()).toMatchObject({ kind: 'active', slot: { version: PREVIOUS } })
  })

  it('reports a held activation fence as retryable without hashing the base launcher', async () => {
    const profile = await createProfile()
    await mkdir(
      join(
        profile.userDataPath,
        '.orca-remote',
        '.orcad-activation-transaction',
        RELAY_INSTALL_LOCK_NAME
      ),
      { recursive: true }
    )
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await profile.select()).toMatchObject({ kind: 'blocked', retry: true })
    }
    expect(profile.baseHashCommands()).toEqual([])
  })

  it('blocks instead of booting the base tarball when re-exec into the slot fails', async () => {
    const profile = await createProfile()
    const boot = await profile.select()
    if (boot.kind !== 'active') {
      throw new Error('expected the active slot')
    }
    const cliEntry = join(boot.slot.slotDir, 'out', 'cli', 'index.js')
    expect(
      reexecSupervisorIntoSlot({
        slot: boot.slot,
        baseAppRoot: profile.appRoot,
        argv: ['node', cliEntry, 'serve'],
        execve: () => {
          throw new Error('must not re-exec from inside the slot')
        }
      })
    ).toEqual({ kind: 'in-slot' })
    const calls: string[][] = []
    expect(
      reexecSupervisorIntoSlot({
        slot: boot.slot,
        baseAppRoot: profile.appRoot,
        argv: ['node', '/base/out/cli/index.js', 'serve', '--supervise'],
        env: {},
        execve: (file, args) => void calls.push([file, ...args])
      })
    ).toEqual({ kind: 'reexeced' })
    expect(calls).toEqual([
      [boot.slot.runtime, boot.slot.runtime, cliEntry, 'serve', '--supervise']
    ])
    expect(
      reexecSupervisorIntoSlot({
        slot: boot.slot,
        baseAppRoot: profile.appRoot,
        argv: ['node', '/base/out/cli/index.js', 'serve'],
        execve: () => {
          throw new Error('ENOEXEC')
        }
      })
    ).toMatchObject({ kind: 'blocked', code: 'orcad_boot_reexec_failed', slot: ACTIVE })
  })
})
