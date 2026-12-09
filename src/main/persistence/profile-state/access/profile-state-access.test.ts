import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { acquireProfileStateMaintenance } from './profile-state-access'
import { profileStateAccessPidNamespace } from './profile-state-access-owner'

const identity = vi.hoisted(() => ({ process: vi.fn<(pid: number) => string | null>() }))
vi.mock('./profile-state-access-identity', () => ({
  profileStateAccessBootIdentity: () => 'boot-a',
  profileStateAccessMachineIdentity: () => 'machine-a',
  profileStateAccessProcessIdentity: identity.process,
  profileStateAccessWrittenThisBoot: () => true
}))

const OWNER_PID = 424_242
// Each platform's own start-identity format, as profileStateAccessProcessIdentity writes it.
const START_PREFIX =
  process.platform === 'win32'
    ? 'win32-creation-ms'
    : process.platform === 'linux'
      ? 'linux-start-ticks'
      : 'darwin-utc-start-ms'
const RECORDED_START = `${START_PREFIX}:1800000000000`

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'profile-state-access-'))
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function writeParticipant(): string {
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
      processStartIdentity: RECORDED_START
    })
  )
  return path
}

// #61561: a stale owner's PID reused by another account's process answers EPERM, not ESRCH.
it('reclaims an owner whose PID another account reused', () => {
  const path = writeParticipant()
  identity.process.mockImplementation((pid) =>
    pid === OWNER_PID ? `${START_PREFIX}:1800000900000` : RECORDED_START
  )
  acquireProfileStateMaintenance(root).release()
  expect(existsSync(path)).toBe(false)
})

it('keeps an owner whose EPERM process is still the one it recorded', () => {
  const path = writeParticipant()
  identity.process.mockReturnValue(RECORDED_START)
  expect(() => acquireProfileStateMaintenance(root)).toThrow(
    'Profile state is in use or its owner is unverifiable'
  )
  expect(existsSync(path)).toBe(true)
})
