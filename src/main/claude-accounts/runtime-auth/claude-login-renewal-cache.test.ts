import { execFile } from 'node:child_process'
import type * as ChildProcessModule from 'node:child_process'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CredentialChangeWatcher } from '../../rate-limits/service/credential-change-fingerprint'
import { claudeLoginRenewalDue } from './claude-login-renewal-due'
import { claudeKeychainService } from './keychain'

vi.mock('node:child_process', async (importOriginal) => {
  const childProcess = await importOriginal<typeof ChildProcessModule>()
  return { ...childProcess, execFile: vi.fn(childProcess.execFile) }
})

const NOW = 1_800_000_000_000
const actualExecFile = vi.mocked(execFile).getMockImplementation()!
const originalPlatform = process.platform
let dir: string

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-renewal-cache-')))
  Object.defineProperty(process, 'platform', { value: 'darwin' })
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.mocked(execFile).mockReset()
  await rm(dir, { recursive: true, force: true })
})

function substituteSecurity(service: string, expiresAt?: number | 'unavailable') {
  const script = `
    const readline = require('node:readline')
    const args = process.argv.slice(1)
    function lookup(command) {
      if (command.includes(${JSON.stringify(service)}) && ${typeof expiresAt === 'number'}) {
        console.log(JSON.stringify({ claudeAiOauth: {
          accessToken: 'fixture', refreshToken: 'fixture', expiresAt: ${JSON.stringify(expiresAt)}
        }}))
        process.exitCode = 0
      } else if (${expiresAt === 'unavailable'}) {
        console.error('find-generic-password: returned -25308')
        process.exitCode = 36
      } else {
        console.error('find-generic-password: returned -25300')
        process.exitCode = 44
      }
    }
    if (args[0] === '-i') {
      readline.createInterface({ input: process.stdin }).on('line', line => {
        if (line.startsWith('find-generic-password ')) lookup(line)
        else if (line) console.error('security: unknown command "' + line + '"')
        else process.exitCode = 0
      })
    } else lookup(args.join(' '))
  `
  const processes: string[][] = []
  const started = Promise.withResolvers<void>()
  vi.mocked(execFile).mockImplementation((_program, args, options, callback) => {
    const securityArgs = [...(args ?? [])]
    processes.push(securityArgs)
    started.resolve()
    return actualExecFile(
      process.execPath,
      ['-e', script, '--', ...securityArgs],
      options,
      callback
    )
  })
  return { processes, started: started.promise }
}

function writeLogin(expiresAt: number): Promise<void> {
  return writeFile(
    path.join(dir, '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: { accessToken: 'fixture', refreshToken: 'fixture', expiresAt }
    })
  )
}

it('shares a single cold Keychain process across alias lookups and drops a due result', async () => {
  const alias = `${dir}-alias`
  await symlink(dir, alias, 'junction')
  try {
    const env = { CLAUDE_CONFIG_DIR: alias }
    const { processes, started } = substituteSecurity(claudeKeychainService(dir), NOW + 660_000)
    const cancelled = new AbortController()
    const abandoned = claudeLoginRenewalDue(env, NOW, cancelled.signal)
    const surviving = claudeLoginRenewalDue(env, NOW)
    await started
    cancelled.abort()
    await expect(abandoned).rejects.toBe(cancelled.signal.reason)
    await expect(surviving).resolves.toBe(false)
    await expect(claudeLoginRenewalDue(env, NOW + 59_999)).resolves.toBe(false)
    expect(processes).toHaveLength(1)

    await expect(claudeLoginRenewalDue(env, NOW + 60_000)).resolves.toBe(true)
    await expect(claudeLoginRenewalDue(env, NOW + 60_000)).resolves.toBe(true)
    expect(processes).toHaveLength(3)
  } finally {
    await rm(alias)
  }
})

it('rechecks a missing Keychain login after one minute', async () => {
  const env = { CLAUDE_CONFIG_DIR: dir }
  const { processes } = substituteSecurity(claudeKeychainService(dir))
  await expect(claudeLoginRenewalDue(env, NOW)).resolves.toBe(false)
  await writeLogin(NOW + 120_000)
  await expect(claudeLoginRenewalDue(env, NOW + 59_999)).resolves.toBe(false)
  expect(processes).toHaveLength(1)
  await expect(claudeLoginRenewalDue(env, NOW + 60_000)).resolves.toBe(true)
  expect(processes).toHaveLength(2)
})

it('checks Keychain again immediately after an unavailable read with a file fallback', async () => {
  const env = { CLAUDE_CONFIG_DIR: dir }
  const service = claudeKeychainService(dir)
  substituteSecurity(service, 'unavailable')
  await writeLogin(NOW + 3_600_000)
  await expect(claudeLoginRenewalDue(env, NOW)).resolves.toBe(false)

  const { processes } = substituteSecurity(service, NOW + 120_000)
  await expect(claudeLoginRenewalDue(env, NOW + 1_000)).resolves.toBe(true)
  expect(processes).toHaveLength(1)
})

it('rechecks immediately when the existing watcher observes a replaced login', async () => {
  const env = { CLAUDE_CONFIG_DIR: dir }
  const watcher = new CredentialChangeWatcher()
  substituteSecurity(claudeKeychainService(dir))
  await writeLogin(NOW + 3_600_000)
  await watcher.watchHost('claude', 'host', dir)
  await expect(claudeLoginRenewalDue(env, NOW)).resolves.toBe(false)

  await rm(path.join(dir, '.credentials.json'))
  await writeLogin(NOW + 120_000)
  await watcher.watchHost('claude', 'host', dir)
  await expect(claudeLoginRenewalDue(env, NOW + 1_000)).resolves.toBe(true)
})

it('rechecks an unobserved replacement once the healthy cache reaches five minutes', async () => {
  const env = { CLAUDE_CONFIG_DIR: dir }
  const service = claudeKeychainService(dir)
  substituteSecurity(service, NOW + 3_600_000)
  await expect(claudeLoginRenewalDue(env, NOW)).resolves.toBe(false)

  const { processes } = substituteSecurity(service, NOW + 840_000)
  await expect(claudeLoginRenewalDue(env, NOW + 299_999)).resolves.toBe(false)
  expect(processes).toHaveLength(0)
  await expect(claudeLoginRenewalDue(env, NOW + 300_000)).resolves.toBe(true)
  expect(processes).toHaveLength(1)
})
