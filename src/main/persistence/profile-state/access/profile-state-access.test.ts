import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { acquireProfileStateMaintenance } from './profile-state-access'
import { profileStateAccessPidNamespace } from './profile-state-access-owner'

const identity = vi.hoisted(() => ({
  boot: vi.fn<() => string | null>(() => 'boot-a'),
  machine: vi.fn<() => string | null>(() => 'machine-a'),
  process: vi.fn<(pid: number) => string | null>()
}))
vi.mock('./profile-state-access-identity', () => ({
  profileStateAccessBootIdentity: identity.boot,
  profileStateAccessMachineIdentity: identity.machine,
  profileStateAccessProcessIdentity: identity.process,
  profileStateAccessWrittenThisBoot: () => true
}))

const OWNER_PID = 424_242
const RECORDED_START = 'linux-start-ticks:1800000000000'
const WIN32_MACHINE_GUID = 'win32-machine-guid:11111111-1111-4111-8111-111111111111'
const WIN32_RECORDED_START = 'win32-creation-ms:1700000000000'
const WIN32_REUSED_START = 'win32-creation-ms:1700000900000'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'profile-state-access-'))
  identity.boot.mockReturnValue('boot-a')
  identity.machine.mockReturnValue('machine-a')
  identity.process.mockReset()
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
  })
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
      host: hostname(),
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

function writeRawParticipant(buildRecord: (token: string) => Record<string, unknown>): string {
  const token = randomUUID()
  const directory = join(root, '.profile-state-access', 'participants', token)
  mkdirSync(directory, { recursive: true })
  const path = join(directory, `${token}.owner`)
  writeFileSync(path, JSON.stringify(buildRecord(token)))
  return path
}

function mockWindowsHost(currentMachine: string | null = WIN32_MACHINE_GUID): void {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  identity.boot.mockReturnValue(null)
  identity.machine.mockReturnValue(currentMachine)
}

// #61561: a stale owner's PID reused by another account's process answers EPERM, not ESRCH.
it.each([
  { actualStart: 'linux-start-ticks:1800000900000', reclaimed: true },
  { actualStart: RECORDED_START, reclaimed: false }
])(
  'EPERM owner whose process start is $actualStart: reclaimed=$reclaimed',
  ({ actualStart, reclaimed }) => {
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

it('reclaims a legacy null-machineIdentity Windows owner when an EPERM process reused its PID', () => {
  mockWindowsHost()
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

it('reads legacy owner files that omit optional identity fields and only reclaims them once exited', () => {
  mockWindowsHost()
  vi.spyOn(process, 'kill').mockReturnValue(true)
  const path = writeRawParticipant((token) => ({
    token,
    pid: OWNER_PID,
    host: hostname(),
    platform: 'win32',
    pidNamespace: null
  }))
  identity.process.mockReturnValue(WIN32_REUSED_START)

  expect(() => acquireProfileStateMaintenance(root).release()).toThrow(
    'Profile state is in use or its owner is unverifiable'
  )
  expect(existsSync(path)).toBe(true)

  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
  })
  acquireProfileStateMaintenance(root).release()

  expect(existsSync(path)).toBe(false)
})
