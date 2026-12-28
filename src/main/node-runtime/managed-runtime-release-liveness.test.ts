import type * as ReleaseUsers from './managed-runtime-release-users'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { runtimeReleasesUse } from './managed-runtime-release-liveness'
import { processStartIdentity } from './managed-runtime-release-users'

vi.mock('./managed-runtime-release-users', async (original) => ({
  ...(await original<typeof ReleaseUsers>()),
  processStartIdentity: vi.fn()
}))

let folder: string | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  if (folder) {
    await rm(folder, { recursive: true, force: true })
  }
})

it('keeps a release while a live writer has an unfinished user record', async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-release-liveness-'))
  const users = join(folder, '.orca-users')
  await mkdir(users)
  const staged = join(users, `.staged-${process.pid}-unfinished`)
  await writeFile(staged, '')

  expect(await runtimeReleasesUse([folder], { identity: false })).toEqual(['used'])
  expect(await runtimeReleasesUse([folder], { identity: true })).toEqual(['used'])
  expect(await readFile(staged, 'utf8')).toBe('')
})

it('keeps a fresh user record when its pid is reused inside the identity cache window', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  folder = await mkdtemp(join(tmpdir(), 'orca-release-liveness-'))
  const users = join(folder, '.orca-users')
  await mkdir(users)
  const record = join(users, String(process.pid))
  await writeFile(record, 'clock-tick:100')
  vi.mocked(processStartIdentity).mockResolvedValueOnce('clock-tick:100')
  expect(await runtimeReleasesUse([folder], { identity: true })).toEqual(['used'])

  await writeFile(record, 'clock-tick:200')
  vi.mocked(processStartIdentity).mockResolvedValueOnce('clock-tick:200')

  expect(await runtimeReleasesUse([folder], { identity: true })).toEqual(['used'])
  expect(await readFile(record, 'utf8')).toBe('clock-tick:200')
})
