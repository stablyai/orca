import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  readAgentCliAutoUpdateAttempt,
  recordAgentCliAutoUpdateAttempt
} from './agent-cli-auto-update-attempts'

let root: string
vi.mock('../orca-profiles/profile-storage-paths', () => ({ getProfileUserDataPath: () => root }))
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cli-attempts-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const launcher = { program: '/home/example/.local/bin/claude', channel: 'stable' } as const
const attempt = {
  highestTargetVersion: '2.1.9',
  attemptedAt: 1000,
  outcome: 'pending',
  noticeShown: false
} as const
const next = { ...attempt, highestTargetVersion: '2.1.10', attemptedAt: 1000 + 86400000 }

it.skipIf(process.platform === 'win32')(
  'claims once across launcher retargets and blocks newer releases for a day after failure',
  async () => {
    const first = { ...launcher, realPath: '/versions/2.1.7' }
    const second = { ...launcher, realPath: '/versions/2.1.8' }
    expect(
      await Promise.all([
        recordAgentCliAutoUpdateAttempt(first, attempt),
        recordAgentCliAutoUpdateAttempt(second, attempt)
      ])
    ).toEqual([true, false])
    expect(await readAgentCliAutoUpdateAttempt(second)).toEqual(attempt)
    expect(await readAgentCliAutoUpdateAttempt({ ...launcher, channel: 'latest' })).toBeUndefined()
    expect(await recordAgentCliAutoUpdateAttempt(second, next)).toBe(false)
    expect(await recordAgentCliAutoUpdateAttempt(first, { ...attempt, outcome: 'failed' })).toBe(
      true
    )
    expect(
      await recordAgentCliAutoUpdateAttempt(second, { ...next, attemptedAt: next.attemptedAt - 1 })
    ).toBe(false)
    expect(await recordAgentCliAutoUpdateAttempt(second, next)).toBe(true)
    expect(await recordAgentCliAutoUpdateAttempt(second, { ...next, outcome: 'succeeded' })).toBe(
      true
    )
    expect(await recordAgentCliAutoUpdateAttempt(first, attempt)).toBe(false)
    const file = join(root, 'agent-cli-auto-update-attempts.json')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
    const disk = await readFile(file, 'utf8')
    expect(disk).not.toContain('/home/')
    expect(disk).not.toContain('/versions/')
    expect(Object.values(JSON.parse(disk))).toEqual([{ ...next, outcome: 'succeeded' }])
  }
)

it('does not erase unknown attempt history on a corrupt read', async () => {
  const file = join(root, 'agent-cli-auto-update-attempts.json')
  await writeFile(file, '{')
  await expect(recordAgentCliAutoUpdateAttempt(launcher, attempt)).rejects.toThrow()
  expect(await readFile(file, 'utf8')).toBe('{')
})
