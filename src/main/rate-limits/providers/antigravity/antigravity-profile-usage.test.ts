// @orca-isolated-worker The billed-turn hold intentionally lasts until process exit.
import { profileAccounts } from '../../../antigravity/profiles/antigravity-profile-accounts'
import { profileBackups } from '../../../antigravity/profiles/agy-profile-service'
import { storedAntigravityReading } from '../../../antigravity/native-account-usage-schema'
import { lock } from '../../../../shared/filesystem/file-lock'
import { access, realpath, writeFile, rename, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { it, expect, vi, beforeEach } from 'vitest'
import * as proxy from '../../../network/system-proxy-child-env'
import * as isolation from '../../../antigravity/profiles/agy-isolation-capability'
import {
  credential,
  refreshedWithoutIdToken
} from '../../../antigravity/native-account-test-fixtures'
import { createAntigravityAccountUsageRecorder } from './antigravity-account-usage'
import {
  fetchInactiveAntigravityAccountUsage as inactive,
  toInactiveAntigravityRecordInput
} from './antigravity-inactive-account-usage'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'
import { hostProbe } from './antigravity-usage-fetcher.test-fixture'
import { profiles, output, host } from './antigravity-profile-usage.test-fixture'
import { profileUsage } from './antigravity-profile-usage'

beforeEach(async () => {
  vi.spyOn(isolation, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: await realpath(process.execPath),
    version: '1.5.22',
    supportsUnified: false
  })
})

it('requires silent usage and keeps refreshed credentials in the private profile', async () => {
  const { runner, root, token, select, data, accounts } = await profiles(2)
  await select(null, 'inactive')
  const recorder = createAntigravityAccountUsageRecorder()
  const candidates = () => recorder.readInactiveCandidates!(host)
  const account = (await candidates()).accounts[0]!
  const run = vi.spyOn(runner, 'run').mockImplementation(async (args, _, options) => {
    expect(args).toEqual([
      '--gemini_dir',
      join(root, 'a0'),
      '--app_data_dir',
      'antigravity-cli',
      'usage',
      '--output-format',
      'json'
    ])
    expect(options?.env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1')
    expect(options?.env?.AGY_ADC_AUTH).toBeUndefined()
    await writeFile(token('a0'), refreshedWithoutIdToken(2))
    return output()
  })
  for (const platform of ['darwin', 'win32'] as const) {
    expect(await inactive(account, { ...runner, platform })).toEqual({ kind: 'skipped' })
  }
  expect(await inactive(account, { ...runner, verifiedVersion: '1.5.21' })).toEqual({
    kind: 'unsupported-runtime'
  })
  expect(run).not.toHaveBeenCalled()
  const result = await inactive(account, runner)
  expect(result).toMatchObject({ kind: 'ok', refreshedCredentials: null })
  run.mockResolvedValue(output())
  expect((await inactive(account, runner)).kind).toBe('ok')
  const input = toInactiveAntigravityRecordInput(account, result)!
  await recorder.recordInactiveReadings!(host, [input])
  const saved = JSON.parse(await readFile(join(root, '.accounts.json'), 'utf8'))
  expect(saved.revision).toBe('inactive')
  expect(storedAntigravityReading(saved.accounts[0], host, 'darwin')?.updatedAt).toBe(
    input.limits!.updatedAt
  )
  expect((await candidates()).accounts[0]?.storedReading?.status).toBe('ok')
  await expect(access(join(data, 'antigravity-accounts'))).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(token('a1'), credential('a1', 2))
  Object.assign(accounts[1]!, { grant: undefined })
  accounts.reverse()
  await select('a1', 'reordered')
  await recorder.readInactiveCandidates!(host)
  const backup = (await profileBackups(new Set(), 1))!.backups[0]!.account
  expect(storedAntigravityReading(backup, host, 'darwin')?.status).toBe('ok')
  expect(backup.usage?.[0]?.source).toBe('verified-profile')
  accounts.reverse()
  await select('a0', 'switched')
  expect((await recorder.readSnapshot(host)).accounts[0]?.rateLimits?.status).toBe('ok')
})

it('rejects an old active CLI and a login for another account', async () => {
  const { runner, token } = await profiles()
  const run = vi.spyOn(runner, 'run')
  vi.mocked(isolation.probeAgyIsolationCapability).mockResolvedValueOnce({
    status: 'supported',
    binaryPath: await realpath(process.execPath),
    version: '1.5.21',
    supportsUnified: false
  })
  expect(await profileUsage(runner)).toBe(false)
  const recorder = createAntigravityAccountUsageRecorder()
  const { login } = await recorder.readSnapshot(host)
  const limits = await fetchAntigravityRateLimits({
    ...hostProbe,
    resolveCommand: async () => process.execPath,
    runCommand: async () => output()
  })
  expect(limits.status).toBe('ok')
  await writeFile(token('a0'), credential('a1', 2))
  await expect(profileUsage(runner)).rejects.toThrow('login changed')
  expect(run).not.toHaveBeenCalled()
  expect(await recorder.finish(host, login!, limits)).toMatchObject({
    switched: true,
    account: null
  })
})

it('uses the native host when System Default is selected', async () => {
  const { select } = await profiles()
  await select(null, 'default')
  const limits = await fetchAntigravityRateLimits({
    ...hostProbe,
    resolveCommand: async () => process.execPath,
    runCommand: async ({ args, env }) => {
      if (args?.[0] === '--version') {
        return output('1.5.22')
      }
      expect(args).toEqual(['usage', '--output-format', 'json'])
      expect(env?.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBeUndefined()
      return output()
    }
  })
  expect(limits.status).toBe('ok')
})

it('holds the file lock through a shared probe while one caller cancels', async () => {
  const { runner, root } = await profiles()
  const first = new AbortController()
  const other = new AbortController()
  const joined = Promise.withResolvers<void>()
  const listen = other.signal.addEventListener.bind(other.signal)
  vi.spyOn(other.signal, 'addEventListener').mockImplementation((...args) => {
    listen(...args)
    joined.resolve()
  })
  const started = Promise.withResolvers<void>()
  runner.run = async (_, __, ___, signal) => {
    started.resolve()
    await joined.promise
    first.abort()
    expect(signal?.aborted).toBe(false)
    await expect(lock(join(root, 'a0', '.credential'), { retries: 0 })).rejects.toMatchObject({
      code: 'ELOCKED'
    })
    return output()
  }
  const pending = profileUsage(runner, first.signal)
  await started.promise
  const live = profileUsage(runner, other.signal)
  expect(await live).toMatchObject({ code: 0 })
  await pending
})

it('keeps the login and retries normally after a proxy failure with a sign-in prompt', async () => {
  const { runner } = await profiles()
  const good = runner.run
  runner.run = async () => ({
    ...output(''),
    code: 1,
    stderr: 'Authentication required. Please visit the URL\nproxyconnect tcp: EOF'
  })
  expect(await profileUsage(runner)).toBe('network')
  expect(await profileAccounts().signedOut()).toEqual([])
  runner.run = good
  expect(await profileUsage(runner)).toMatchObject({ code: 0 })
})

it('retains a cancelled sign-in challenge until explicit refresh', async () => {
  const { runner, select, token, accounts } = await profiles(2)
  const controller = new AbortController()
  runner.run = async () => {
    controller.abort()
    return { ...output(''), code: 1, stderr: 'Authentication required. Please visit the URL' }
  }
  expect(await profileUsage(runner, controller.signal)).toBe('sign-in-hold')
  runner.run = async () => output()
  expect(await profileUsage(runner)).toBe('sign-in-hold')
  await writeFile(token('a1'), credential('a1', 2))
  Object.assign(accounts[1]!, { grant: undefined })
  await select('a1', 'changed')
  const backups = async () => (await profileBackups(new Set(), 1))?.backups.map((b) => b.account.id)
  expect(await backups()).toEqual([])
  await select('a0', 'back')
  expect(await profileUsage(runner, undefined, undefined, true)).toMatchObject({ code: 0 })
  await select('a1', 'again')
  expect(await backups()).toEqual(['a0'])
})

it('allows agy to renew an expired login but rejects a different account after usage', async () => {
  const { token, runner, accounts, select } = await profiles()
  Object.assign(accounts[0]!, { email: 'a@example.invalid' })
  await select('a0', 'saved')
  await writeFile(token('a0'), refreshedWithoutIdToken(1).replace('2030-', '2020-'))
  const recorder = createAntigravityAccountUsageRecorder()
  const { login } = await recorder.readSnapshot(host)
  runner.run = async () => {
    await writeFile(token('a0'), refreshedWithoutIdToken(2, 'rotated'))
    return output()
  }
  expect(await profileUsage(runner)).toMatchObject({ code: 0 })
  const limits = await fetchAntigravityRateLimits({
    ...hostProbe,
    resolveCommand: async () => process.execPath,
    runCommand: async () => output()
  })
  expect(await recorder.finish(host, login!, limits)).toMatchObject({
    switched: false,
    account: { id: 'a0' }
  })
  runner.run = async () => {
    await writeFile(token('a0'), refreshedWithoutIdToken(3, 'changed', 'other@example.invalid'))
    return output()
  }
  await expect(profileUsage(runner)).rejects.toThrow('login changed')
})

it.skipIf(process.platform !== 'linux').each(['lookup', 'failover'])(
  'rejects replacement during proxy %s',
  async (stage) => {
    const { data } = await profiles()
    const command = join(data, 'agy')
    await writeFile(command, '1.5.22', { mode: 0o700 })
    vi.mocked(isolation.probeAgyIsolationCapability).mockResolvedValue({
      status: 'supported',
      binaryPath: command,
      version: '1.5.22',
      supportsUnified: false
    })
    const starts: string[] = []
    const replace = async () => {
      await writeFile(`${command}.new`, '1.5.21', { mode: 0o700 })
      await rename(`${command}.new`, command)
    }
    const lookup = vi
      .spyOn(proxy, 'resolveConfiguredOrSystemProxyEnv')
      .mockImplementation(async (env) => {
        if (stage === 'lookup') {
          await replace()
        }
        return { env, fallbackEnvs: [env ?? {}], source: 'none' }
      })
    const limits = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => command,
      runCommand: async ({ program }) => {
        starts.push(await readFile(program, 'utf8'))
        await replace()
        return { ...output(''), code: 1, stderr: 'proxyconnect tcp: EOF' }
      }
    })
    expect(lookup).toHaveBeenCalledOnce()
    expect(starts).toEqual(stage === 'lookup' ? [] : ['1.5.22'])
    expect(limits.status).not.toBe('ok')
  }
)

it('discards a quota reading after a switch but latches billed output even on abort', async () => {
  const { runner, select } = await profiles()
  runner.run = async () => {
    await select(null, 'moved')
    return output()
  }
  await expect(profileUsage(runner)).rejects.toThrow('Selection changed')
  await select('a0', 'back')
  const controller = new AbortController()
  runner.run = async () => {
    await select(null, 'away')
    controller.abort()
    return output(`${output().stdout}\n{"num_turns":1}`)
  }
  expect(await profileUsage(runner, controller.signal)).toBe(false)
  await select('a0', 'again')
  runner.run = async () => {
    throw new Error('unsafe retry')
  }
  expect(await profileUsage(runner)).toBe(false)
})
