import { runProcessSync } from '@orca/process-host'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { acquireProfileStateMaintenance } from './profile-state-access'
import { profileStateAccessPidNamespace } from './profile-state-access-owner'

const identity = vi.hoisted(() => ({ process: vi.fn<(pid: number) => string | null>() }))
vi.mock(import('node:os'), async (importOriginal) => ({ ...(await importOriginal()) }))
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
  root = mkdtempSync(join(os.tmpdir(), 'profile-state-access-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  identity.process.mockReset()
  rmSync(root, { recursive: true, force: true })
})

function writeParticipant(
  pid: number,
  {
    host = os.hostname(),
    processStartIdentity
  }: { host?: string; processStartIdentity?: string } = {}
): string {
  const token = randomUUID()
  const directory = join(root, '.profile-state-access', 'participants', token)
  mkdirSync(directory, { recursive: true })
  const path = join(directory, `${token}.owner`)
  writeFileSync(
    path,
    JSON.stringify({
      token,
      pid,
      host,
      platform: process.platform,
      pidNamespace: profileStateAccessPidNamespace(),
      ...(processStartIdentity === undefined
        ? {}
        : { bootIdentity: 'boot-a', machineIdentity: 'machine-a', processStartIdentity })
    })
  )
  return path
}

describe('when the owner PID probe returns EPERM', () => {
  beforeEach(() => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
    })
  })

  // #61561: a stale owner's PID reused by another account's process answers EPERM, not ESRCH.
  it.each([
    { actualStart: 'linux-start-ticks:1800000900000', reclaimed: true },
    { actualStart: RECORDED_START, reclaimed: false }
  ])(
    'EPERM owner whose process start is $actualStart: reclaimed=$reclaimed',
    ({ actualStart, reclaimed }) => {
      const path = writeParticipant(OWNER_PID, { processStartIdentity: RECORDED_START })
      identity.process.mockImplementation((pid) =>
        pid === OWNER_PID ? actualStart : RECORDED_START
      )
      const acquire = (): void => acquireProfileStateMaintenance(root).release()
      if (reclaimed) {
        acquire()
      } else {
        expect(acquire).toThrow('Profile state is in use or its owner is unverifiable')
      }
      expect(existsSync(path)).toBe(!reclaimed)
    }
  )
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

  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.spyOn(os, 'hostname').mockReturnValue('Orca-Desktop')
  const stale = writeParticipant(exitedPid, { host: 'ORCA-DESKTOP' })
  acquireProfileStateMaintenance(root).release()
  expect(existsSync(stale)).toBe(false)

  const live = writeParticipant(process.pid, { host: 'ORCA-DESKTOP' })
  expect(() => acquireProfileStateMaintenance(root)).toThrow('Profile state is in use')
  expect(existsSync(live)).toBe(true)
})
