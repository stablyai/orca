import { runProcessSync } from '@orca/process-host'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { acquireProfileStateMaintenance } from './profile-state-access'

vi.mock(import('node:os'), async (importOriginal) => ({
  ...(await importOriginal()),
  hostname: () => 'Orca-Desktop'
}))

it('reclaims an exited Windows profile owner across hostname casing differences and keeps a live one', () => {
  const child = runProcessSync({
    program: process.execPath,
    args: ['-p', 'process.pid']
  })
  expect(child.code).toBe(0)
  const exitedPid = Number(child.stdout.trim())
  expect(exitedPid).toBeGreaterThan(0)
  expect(() => process.kill(exitedPid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))

  const root = mkdtempSync(join(tmpdir(), 'orca-profile-owner-'))
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const writeOwner = (pid: number): string => {
    const token = randomUUID()
    const dir = join(root, '.profile-state-access', 'participants', token)
    mkdirSync(dir, { recursive: true })
    const entry = join(dir, `${token}.owner`)
    writeFileSync(
      entry,
      JSON.stringify({ token, pid, host: 'ORCA-DESKTOP', platform: 'win32', pidNamespace: null })
    )
    return entry
  }
  try {
    const stale = writeOwner(exitedPid)
    acquireProfileStateMaintenance(root).release()
    expect(existsSync(stale)).toBe(false)

    const live = writeOwner(process.pid)
    expect(() => acquireProfileStateMaintenance(root)).toThrow('Profile state is in use')
    expect(existsSync(live)).toBe(true)
  } finally {
    platform.mockRestore()
    rmSync(root, { recursive: true, force: true })
  }
})
