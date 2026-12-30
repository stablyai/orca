import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireOrcadInstanceLock, ORCAD_LOCK_FILE_NAME } from './orcad-instance-lock'
import { readOrcadInstanceLockRecord, type OrcadLockRecord } from './orcad-instance-lock-record'
import { orcadLockRecoveryPrefix } from './orcad-instance-lock-reclaim'
import {
  readLinuxPidNamespaceView,
  type LinuxPidNamespaceView
} from './orcad-lock-ended-pid-namespace'

const roots: string[] = []

function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'orcad-ns-lock-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

// The lock a distro instance left behind before `wsl --terminate`: same kernel boot, older namespace.
const previousInstance: OrcadLockRecord = {
  pid: 1234,
  startedAtMs: 1,
  identity: 'uid-1000',
  version: '1.0.0-test',
  acquiredAt: '2026-01-01T00:00:00.000Z',
  nonce: 'previous-instance',
  machineIdentity: 'machine-a',
  bootId: 'boot-a',
  linuxPidNs: '[111]',
  linuxStartTicks: '500'
}

type Overrides = {
  wslHostOrcad?: boolean
  view?: LinuxPidNamespaceView
  machineIdentity?: string | null
  dataRootIsOnLocalDisk?: boolean
  onRootDevice?: boolean
  /** Nonce of the lock whose holder's own socket was proven dead. */
  provenDead?: string
}

function acquire(root: string, overrides: Overrides = {}) {
  const seen: string[][] = []
  const lock = acquireOrcadInstanceLock(root, {
    platform: 'linux',
    identity: () => 'uid-1000',
    version: () => '1.0.0-test',
    startedAtMs: () => 1_000,
    incarnation: () => ({ linuxStartTicks: '900', bootId: 'boot-a', linuxPidNs: '[222]' }),
    // The old PID is reused here by an unrelated live process.
    processIsAlive: () => true,
    holderIdentity: () => 'unproven',
    machineIdentity: () =>
      overrides.machineIdentity === undefined ? 'machine-a' : overrides.machineIdentity,
    dataRootIsOnLocalDisk: () => overrides.dataRootIsOnLocalDisk ?? true,
    enforcePrivateDataRoot: false,
    wslHostOrcad: () => overrides.wslHostOrcad ?? true,
    dataRootOnRootDevice: () => overrides.onRootDevice ?? true,
    reclaimConfirmed: (record) => record.nonce === overrides.provenDead,
    pidNamespaceView: (own, namespace) => {
      seen.push([own, namespace])
      return overrides.view ?? 'ended'
    }
  })
  return { lock, seen }
}

describe('orcad instance lock from an ended WSL distro instance', () => {
  it('reclaims a same-boot lock whose PID namespace ended, judged from our own namespace', () => {
    const root = makeRoot()
    const lockPath = join(root, ORCAD_LOCK_FILE_NAME)
    writeFileSync(lockPath, JSON.stringify(previousInstance))
    const { lock, seen } = acquire(root)
    expect(seen).toEqual([['[222]', '[111]']])
    expect(readOrcadInstanceLockRecord(lockPath)).toMatchObject({
      nonce: lock.record.nonce,
      linuxPidNs: '[222]'
    })
    lock.release()
  })

  it('takes over from a reclaimer the ended instance left mid-recovery', () => {
    const root = makeRoot()
    const lockPath = join(root, ORCAD_LOCK_FILE_NAME)
    const contents = JSON.stringify(previousInstance)
    writeFileSync(lockPath, contents)
    const generation = `${orcadLockRecoveryPrefix(lockPath, contents)}0`
    mkdirSync(generation)
    writeFileSync(
      join(generation, 'owner'),
      JSON.stringify({ ...previousInstance, pid: 1300, nonce: 'previous-reclaimer' })
    )
    const { lock } = acquire(root)
    expect(readOrcadInstanceLockRecord(lockPath)?.nonce).toBe(lock.record.nonce)
    lock.release()
  })

  it.each([
    ['the namespace view is live', { view: 'live' }],
    ['the namespace view is unknown (nested judge, unreadable links)', { view: 'unknown' }],
    ['this orcad was not started by the WSL launch guard', { wslHostOrcad: false }],
    ['the data root is not on local disk', { dataRootIsOnLocalDisk: false }],
    [
      'the data root is on another device than / (a shared wsl --mount disk)',
      { onRootDevice: false }
    ],
    ['the lock names another machine', { machineIdentity: 'machine-b' }],
    ['this machine has no machine id', { machineIdentity: null }]
  ] as const)('keeps refusing when %s', (_why, overrides) => {
    const root = makeRoot()
    const lockPath = join(root, ORCAD_LOCK_FILE_NAME)
    writeFileSync(lockPath, JSON.stringify(previousInstance))
    expect(() => acquire(root, overrides)).toThrow(
      expect.objectContaining({ code: 'orcad_instance_lock_holder_unverifiable' })
    )
    expect(readOrcadInstanceLockRecord(lockPath)?.nonce).toBe('previous-instance')
  })
})

describe('orcad instance lock of a killed container, its socket proven dead', () => {
  const container = { wslHostOrcad: false, provenDead: 'previous-instance' }

  it('is taken although its PID names a process here that cannot be read (hidepid)', () => {
    const root = makeRoot()
    const lockPath = join(root, ORCAD_LOCK_FILE_NAME)
    writeFileSync(lockPath, JSON.stringify(previousInstance))
    const { lock } = acquire(root, container)
    expect(readOrcadInstanceLockRecord(lockPath)?.nonce).toBe(lock.record.nonce)
    lock.release()
  })

  it.each([
    ['the proof was for a lock since replaced', { provenDead: 'earlier-lock' }],
    ['the lock names another machine', { machineIdentity: 'machine-b' }]
  ])('is kept when %s', (_why, overrides) => {
    const root = makeRoot()
    const lockPath = join(root, ORCAD_LOCK_FILE_NAME)
    writeFileSync(lockPath, JSON.stringify(previousInstance))
    expect(() => acquire(root, { ...container, ...overrides })).toThrow(
      expect.objectContaining({ code: 'orcad_instance_lock_holder_unverifiable' })
    )
    expect(readOrcadInstanceLockRecord(lockPath)?.nonce).toBe('previous-instance')
  })
})

describe('readLinuxPidNamespaceView', () => {
  type Fake = {
    ns: string
    comm?: string
    argv0?: string
    nspid?: string
    unreadable?: boolean
    statusUnreadable?: boolean
  }
  const init: Fake = { ns: '[222]', comm: 'SessionLeader', argv0: '/init', nspid: '9' }
  const uid = process.getuid?.() ?? 0

  function view(processes: Record<string, Fake>, selfNspid = '700', viewUid = uid) {
    const proc = join(makeRoot(), 'proc')
    mkdirSync(join(proc, 'self'), { recursive: true })
    writeFileSync(join(proc, 'self/status'), `Name:\tnode\nNSpid:\t${selfNspid}\n`)
    for (const [pid, fake] of Object.entries(processes)) {
      mkdirSync(join(proc, pid, 'ns'), { recursive: true })
      symlinkSync(`pid:${fake.ns}`, join(proc, pid, 'ns/pid'))
      writeFileSync(join(proc, pid, 'comm'), `${fake.comm ?? 'node'}\n`)
      writeFileSync(join(proc, pid, 'cmdline'), `${fake.argv0 ?? 'node'}\0x\0`)
      writeFileSync(join(proc, pid, 'status'), `Name:\tx\nNSpid:\t${fake.nspid ?? pid}\n`)
      if (fake.unreadable) {
        chmodSync(join(proc, pid, 'ns'), 0o000)
      }
      if (fake.statusUnreadable) {
        chmodSync(join(proc, pid, 'status'), 0o000)
      }
    }
    try {
      return readLinuxPidNamespaceView('[222]', '[111]', proc, viewUid)
    } finally {
      for (const [pid, fake] of Object.entries(processes)) {
        if (fake.unreadable) {
          chmodSync(join(proc, pid, 'ns'), 0o700)
        }
        if (fake.statusUnreadable) {
          chmodSync(join(proc, pid, 'status'), 0o600)
        }
      }
    }
  }

  it('is ended from the top-level namespace when no process of ours is in the lock namespace', () => {
    expect(view({ '9': init, '50': { ns: '[222]' } })).toBe('ended')
    expect(view({ '9': { ...init, comm: 'Relay(51)' }, '50': { ns: '[222]' } })).toBe('ended')
  })

  // Windows QA, systemd distro: `systemd --user` and `(sd-pam)` are ours, but their ns links are unreadable (ptrace denied).
  it('places processes of ours whose ns link is unreadable (ptrace denied) by their single NSpid entry (systemd distro)', () => {
    expect(
      view({
        '305': { ...init, nspid: '305', unreadable: true },
        '306': { ...init, comm: 'Relay(307)', nspid: '306', unreadable: true },
        '335': { ns: '[222]', comm: 'systemd', nspid: '335', unreadable: true },
        '336': { ns: '[222]', comm: '(sd-pam)', nspid: '336', unreadable: true },
        '735': { ns: '[222]' }
      })
    ).toBe('ended')
  })

  it.each([
    ['WSL /init is not visible (a nested launcher with its own /proc)', { '50': { ns: '[222]' } }],
    ['the visible /init is nested', { '9': { ...init, nspid: '9\t1' }, '50': { ns: '[222]' } }],
    [
      'the session process is not /init',
      { '9': { ...init, argv0: '/bin/sh' }, '50': { ns: '[222]' } }
    ],
    ['our own namespace is not shown', { '9': { ...init, ns: '[444]' } }],
    [
      'an unreadable link belongs to a process in a nested namespace (could be the lock one)',
      { '9': init, '50': { ns: '[222]' }, '70': { ns: '[111]', unreadable: true, nspid: '70\t3' } }
    ],
    [
      'neither the link nor the status of one of our processes can be read',
      {
        '9': init,
        '50': { ns: '[222]' },
        '70': { ns: '[333]', unreadable: true, statusUnreadable: true }
      }
    ]
  ] as const)('is unknown when %s', (_why, processes) => {
    expect(view(processes)).toBe('unknown')
  })

  it('ignores other users processes, so with none of ours it cannot see our namespace', () => {
    expect(view({ '9': init, '50': { ns: '[222]' } }, '700', uid + 1)).toBe('unknown')
  })
})
