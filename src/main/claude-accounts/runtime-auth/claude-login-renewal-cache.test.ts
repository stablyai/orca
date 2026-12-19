import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import {
  claudeHelperLoginProblem,
  invalidateClaudeLoginRenewalChecks
} from './claude-login-renewal-due'
import { claudeKeychainService } from './keychain'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))
const NOW = 1_800_000_000_000
let dir: string
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-renewal-cache-')))
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(runProcess).mockReset()
  vi.useRealTimers()
  invalidateClaudeLoginRenewalChecks()
  await rm(dir, { recursive: true, force: true })
})

function answer(expiresAt: number) {
  return {
    code: 0,
    signal: null,
    timedOut: false,
    stderr: '',
    stdout: JSON.stringify({
      claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt }
    })
  }
}

it('shares one quiet lookup across aliases and lets one waiter cancel independently', async () => {
  await symlink(dir, join(dir, 'alias'), 'junction')
  const env = { CLAUDE_CONFIG_DIR: 'alias' }
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof runProcess>>>()
  vi.mocked(runProcess).mockReturnValue(pending.promise)
  const cancel = new AbortController()
  const abandoned = claudeHelperLoginProblem(env, dir, cancel.signal)
  const surviving = claudeHelperLoginProblem(env, dir)
  await vi.waitFor(() => expect(runProcess).toHaveBeenCalledTimes(1))
  cancel.abort()
  await expect(abandoned).rejects.toBe(cancel.signal.reason)
  pending.resolve(answer(NOW + 3_600_000))
  expect(await surviving).toBeNull()
  expect(runProcess).toHaveBeenCalledTimes(1)
  expect(vi.mocked(runProcess).mock.calls[0][0].args).toEqual(
    expect.arrayContaining([claudeKeychainService(join(dir, 'alias')), claudeKeychainService(dir)])
  )
  vi.mocked(runProcess).mockResolvedValue(answer(NOW))
  expect(await claudeHelperLoginProblem(env, dir)).toContain('renewal')
})

it('rejects a login changed mid-read and never lets a healthy file hide an expired Keychain token', async () => {
  const env = { CLAUDE_CONFIG_DIR: dir }
  vi.mocked(runProcess).mockImplementationOnce(async () => {
    invalidateClaudeLoginRenewalChecks()
    return answer(NOW + 3_600_000)
  })
  expect(await claudeHelperLoginProblem(env, dir)).toContain('verify')
  await writeFile(join(dir, '.credentials.json'), answer(NOW + 3_600_000).stdout)
  vi.mocked(runProcess).mockResolvedValue(answer(NOW - 1000))
  expect(await claudeHelperLoginProblem(env, dir)).toContain('renewal')
})
