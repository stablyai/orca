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
const RECORDED_START = 'linux-start-ticks:1800000000000'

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
