import { runProcessSync } from '@orca/process-host'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { acquireProfileStateMaintenance } from './profile-state-access'
import { profileStateAccessPidNamespace } from './profile-state-access-owner'

const identity = vi.hoisted(() => ({
  boot: vi.fn<() => string | null>(() => 'boot-a'),
  machine: vi.fn<() => string | null>(() => 'machine-a'),
  process: vi.fn<(pid: number) => string | null>()
}))
vi.mock(import('node:os'), async (importOriginal) => ({ ...(await importOriginal()) }))
vi.mock(import('./profile-state-access-identity'), async (importOriginal) => ({
  ...(await importOriginal()),
  profileStateAccessBootIdentity: identity.boot,
  profileStateAccessMachineIdentity: identity.machine,
  profileStateAccessProcessIdentity: identity.process
}))

const OWNER_PID = 424_242
const RECORDED_START = 'linux-start-ticks:1800000000000'
const WIN32_MACHINE_GUID = 'win32-machine-guid:11111111-1111-4111-8111-111111111111'
const WIN32_RECORDED_START = 'win32-creation-ms:1700000000000'
const WIN32_REUSED_START = 'win32-creation-ms:1700000900000'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(os.tmpdir(), 'profile-state-access-'))
  identity.boot.mockReturnValue('boot-a')
  identity.machine.mockReturnValue('machine-a')
  identity.process.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function writeParticipant(record: Record<string, unknown> = {}): string {
  const token = randomUUID()
  const directory = join(root, '.profile-state-access', 'participants', token)
  mkdirSync(directory, { recursive: true })
  const path = join(directory, `${token}.owner`)
  writeFileSync(
    path,
    JSON.stringify({
      token,
      pid: OWNER_PID,
      host: os.hostname(),
      platform: process.platform,
      pidNamespace: profileStateAccessPidNamespace(),
      bootIdentity: 'boot-a',
      machineIdentity: 'machine-a',
      processStartIdentity: RECORDED_START,
      ...record
    })
  )
  return path
}

function mockWindowsHost(currentMachine: string | null = WIN32_MACHINE_GUID): void {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  identity.boot.mockReturnValue(null)
  identity.machine.mockReturnValue(currentMachine)
}

function mockPermissionDenied(): void {
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
  })
}

// #61561: a stale owner's PID reused by another account's process answers EPERM, not ESRCH.
it.each([
  { actualStart: 'linux-start-ticks:1800000900000', reclaimed: true },
  { actualStart: RECORDED_START, reclaimed: false }
])(
  'EPERM owner whose process start is $actualStart: reclaimed=$reclaimed',
  ({ actualStart, reclaimed }) => {
    mockPermissionDenied()
    const path = writeParticipant()
    identity.process.mockImplementation((pid) => (pid === OWNER_PID ? actualStart : RECORDED_START))
    const acquire = (): void => acquireProfileStateMaintenance(root).release()
    if (reclaimed) {
      acquire()
    } else {
      expect(acquire).toThrow('Profile state is in use or its owner is unverifiable')
    }
    expect(existsSync(path)).toBe(!reclaimed)
  }
)

// #61561: pre-#61783 Windows orcad owners wrote machineIdentity: null with win32-creation-ms.
it('reclaims a legacy null-machineIdentity Windows owner when a same-user process reused its PID', () => {
  mockWindowsHost()
  vi.spyOn(process, 'kill').mockReturnValue(true)
  const path = writeParticipant({
    platform: 'win32',
    pidNamespace: null,
    bootIdentity: null,
    machineIdentity: null,
    processStartIdentity: WIN32_RECORDED_START
  })
  identity.process.mockReturnValue(WIN32_REUSED_START)

  acquireProfileStateMaintenance(root).release()

  expect(existsSync(path)).toBe(false)
})

it('still blocks a live legacy null-machineIdentity Windows owner with matching start time', () => {
  mockWindowsHost()
  vi.spyOn(process, 'kill').mockReturnValue(true)
  const path = writeParticipant({
    platform: 'win32',
    pidNamespace: null,
    bootIdentity: null,
    machineIdentity: null,
    processStartIdentity: WIN32_RECORDED_START
  })
  identity.process.mockImplementation((pid) =>
    pid === OWNER_PID ? WIN32_RECORDED_START : WIN32_REUSED_START
  )

  expect(() => acquireProfileStateMaintenance(root).release()).toThrow(
    'Profile state is in use or its owner is unverifiable'
  )
  expect(existsSync(path)).toBe(true)
})

it('still blocks a Windows owner that recorded a machineIdentity when the current machine identity is unavailable', () => {
  mockWindowsHost(null)
  vi.spyOn(process, 'kill').mockReturnValue(true)
  const path = writeParticipant({
    platform: 'win32',
    pidNamespace: null,
    bootIdentity: null,
    machineIdentity: WIN32_MACHINE_GUID,
    processStartIdentity: WIN32_RECORDED_START
  })
  identity.process.mockReturnValue(WIN32_REUSED_START)

  expect(() => acquireProfileStateMaintenance(root).release()).toThrow(
    'Profile state is in use or its owner is unverifiable'
  )
  expect(existsSync(path)).toBe(true)
})

it('reclaims an exited Windows profile owner across hostname casing differences and keeps a live one', () => {
  const child = runProcessSync({
    program: process.execPath,
    args: ['-p', 'process.pid']
  })
  expect(child.code).toBe(0)
  const exitedPid = Number(child.stdout.trim())
  expect(exitedPid).toBeGreaterThan(0)
  expect(() => process.kill(exitedPid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))

  mockWindowsHost()
  vi.spyOn(os, 'hostname').mockReturnValue('Orca-Desktop')
  const owner = {
    host: 'ORCA-DESKTOP',
    bootIdentity: null,
    machineIdentity: null,
    processStartIdentity: null
  }
  const stale = writeParticipant({ ...owner, pid: exitedPid })
  acquireProfileStateMaintenance(root).release()
  expect(existsSync(stale)).toBe(false)

  const live = writeParticipant({ ...owner, pid: process.pid })
  expect(() => acquireProfileStateMaintenance(root)).toThrow('Profile state is in use')
  expect(existsSync(live)).toBe(true)
})

// #61561: macOS changes its own host name (HOST, HOST.local), which blocked startup after a restart.
it.skipIf(process.platform === 'win32')(
  'reclaims an earlier-boot owner of a renamed Mac, but not a record written in this boot',
  () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.spyOn(os, 'hostname').mockReturnValue('HOST.local')
    const path = writeParticipant({ host: 'HOST', pidNamespace: null, bootIdentity: 'boot-b' })

    expect(() => acquireProfileStateMaintenance(root)).toThrow('Profile state is in use')
    expect(existsSync(path)).toBe(true)

    utimesSync(path, 1, 1)
    acquireProfileStateMaintenance(root).release()
    expect(existsSync(path)).toBe(false)
  }
)

it.skipIf(process.platform === 'win32')(
  'keeps the owner of another Mac with another host name',
  () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.spyOn(os, 'hostname').mockReturnValue('HOST.local')
    const path = writeParticipant({
      host: 'HOST',
      pidNamespace: null,
      bootIdentity: 'boot-b',
      machineIdentity: 'machine-b'
    })
    utimesSync(path, 1, 1)

    expect(() => acquireProfileStateMaintenance(root)).toThrow('Profile state is in use')
    expect(existsSync(path)).toBe(true)
  }
)
