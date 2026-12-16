import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireOrcadInstanceLock, ORCAD_LOCK_FILE_NAME } from './orcad-instance-lock'
import { readOrcadInstanceLockRecord, type OrcadLockRecord } from './orcad-instance-lock-record'
import { linuxPidNamespaceHasVisibleProcess } from './orcad-lock-ended-pid-namespace'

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

function acquire(
  root: string,
  overrides: {
    wslGuest?: boolean
    visible?: boolean | null
    machineIdentity?: string
    dataRootIsOnLocalDisk?: boolean
  } = {}
) {
  return acquireOrcadInstanceLock(root, {
    platform: 'linux',
    identity: () => 'uid-1000',
    version: () => '1.0.0-test',
    startedAtMs: () => 1_000,
    incarnation: () => ({ linuxStartTicks: '900', bootId: 'boot-a', linuxPidNs: '[222]' }),
    // The old PID is reused here by an unrelated live process.
    processIsAlive: () => true,
    holderIdentity: () => 'unproven',
    machineIdentity: () => overrides.machineIdentity ?? 'machine-a',
    dataRootIsOnLocalDisk: () => overrides.dataRootIsOnLocalDisk ?? true,
    enforcePrivateDataRoot: false,
    wslGuest: () => overrides.wslGuest ?? true,
    pidNamespaceHasVisibleProcess: () =>
      overrides.visible === undefined ? false : overrides.visible
  })
}

describe('orcad instance lock from an ended WSL distro instance', () => {
  it('reclaims a same-boot lock whose PID namespace no process here is in', () => {
    const root = makeRoot()
    const lockPath = join(root, ORCAD_LOCK_FILE_NAME)
    writeFileSync(lockPath, JSON.stringify(previousInstance))
    const lock = acquire(root)
    expect(readOrcadInstanceLockRecord(lockPath)).toMatchObject({
      nonce: lock.record.nonce,
      linuxPidNs: '[222]'
    })
    lock.release()
  })

  it.each([
    ['a process here is still in that namespace', { visible: true }],
    ['/proc cannot show namespaces', { visible: null }],
    ['this is not a WSL guest', { wslGuest: false }],
    ['the data root is not on local disk', { dataRootIsOnLocalDisk: false }],
    ['the lock names another machine', { machineIdentity: 'machine-b' }]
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

describe('linuxPidNamespaceHasVisibleProcess', () => {
  function fakeProc(links: Record<string, string>): string {
    const proc = join(makeRoot(), 'proc')
    mkdirSync(proc)
    for (const [pid, link] of Object.entries(links)) {
      mkdirSync(join(proc, pid, 'ns'), { recursive: true })
      symlinkSync(link, join(proc, pid, 'ns/pid'))
    }
    mkdirSync(join(proc, 'sys'))
    return proc
  }

  it('finds a process in the namespace, including one in a child namespace', () => {
    expect(
      linuxPidNamespaceHasVisibleProcess('[111]', fakeProc({ '1': 'pid:[222]', '9': 'pid:[111]' }))
    ).toBe(true)
  })

  it('answers false when every readable process is elsewhere', () => {
    expect(linuxPidNamespaceHasVisibleProcess('[111]', fakeProc({ '1': 'pid:[222]' }))).toBe(false)
  })

  it('answers null when no namespace link is readable', () => {
    expect(linuxPidNamespaceHasVisibleProcess('[111]', fakeProc({}))).toBeNull()
    expect(linuxPidNamespaceHasVisibleProcess('[111]', join(makeRoot(), 'missing'))).toBeNull()
  })
})
