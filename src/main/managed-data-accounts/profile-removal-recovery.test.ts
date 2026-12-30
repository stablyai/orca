import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import * as fileSystem from 'node:fs'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ManagedDataAccountProvider } from '#shared/agent-accounts/managed-account-types'
import { writeSecureFile } from '#shared/secure-storage/secure-file'
import * as paths from '../orca-profiles/profile-storage-paths'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { eraseRpcMethods } from '../runtime/rpc/core'
import { DATA_ACCOUNT_METHODS } from '../runtime/rpc/methods/accounts/data-account-methods'
import { checkOpenCodeTerminals } from '../pty/opencode-terminal-profile'
import { ManagedDataAccountService } from './service'

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof fileSystem>())
}))

const cli = vi.hoisted(() => ({ find: vi.fn(), run: vi.fn() }))
vi.mock('../command-path/command-path-resolver', () => ({ resolveCommandOnLocalPath: cli.find }))
vi.mock('@orca/process-host', () => ({ runProcess: cli.run }))

let root: string
let storage: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-account-removal-recovery-'))
  storage = join(root, 'managed')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function interruptedRemoval(
  provider: ManagedDataAccountProvider = 'devin',
  id: string = randomUUID()
) {
  const providerRoot = join(storage, provider)
  const directory = join(providerRoot, id)
  const credentialsPath = join(directory, 'data', 'test-credentials')
  const metadataPath = join(providerRoot, 'accounts.json')
  const rollbackPath = `${metadataPath}.${id}.rollback`
  const before = {
    accounts: [{ id, label: 'Private test profile', integrations: [], createdAt: 1 }],
    activeAccountId: id
  }
  mkdirSync(join(directory, 'data'), { recursive: true })
  writeFileSync(credentialsPath, 'private-test-only-credential')
  expect(writeSecureFile(rollbackPath, JSON.stringify(before), { durable: true })).toBe(true)
  expect(
    writeSecureFile(metadataPath, JSON.stringify({ accounts: [], activeAccountId: null }), {
      durable: true
    })
  ).toBe(true)
  return { id, providerRoot, directory, credentialsPath, metadataPath, rollbackPath, before }
}

async function finishStartup(service: ManagedDataAccountService) {
  await service.select('devin', null)
}

it.each(['damaged', 'missing command', 'reused PID', 'live'])(
  'blocks removal only for a confirmed service that survives stop (%s)',
  async (state) => {
    const { id, metadataPath, before, directory } = interruptedRemoval('opencode')
    writeFileSync(metadataPath, JSON.stringify(before))
    const dir = join(directory, 'state', 'opencode')
    mkdirSync(dir, { recursive: true })
    const url = 'http://localhost:4096'
    const file = JSON.stringify({ pid: process.pid, url })
    writeFileSync(join(dir, 'service.json'), state === 'damaged' ? '{' : file)
    cli.find.mockResolvedValue(state === 'missing command' ? null : 'opencode')
    cli.run.mockResolvedValue({ code: 0, stdout: state === 'reused PID' ? 'stopped' : url })
    const removal = new ManagedDataAccountService(storage).remove('opencode', id)
    await (state === 'live' ? expect(removal).rejects.toThrow('Close it') : removal)
    expect(existsSync(directory)).toBe(state === 'live')
  }
)

it.each(['EPERM', 'EBUSY'])(
  'keeps the login and selection when quarantine fails with %s',
  async (code) => {
    const { id, metadataPath, before, credentialsPath, directory } = interruptedRemoval('opencode')
    writeFileSync(metadataPath, JSON.stringify(before))
    const service = new ManagedDataAccountService(storage)
    const rename = fileSystem.renameSync
    vi.spyOn(fileSystem, 'renameSync').mockImplementation((from, to) => {
      if (from === directory) {
        throw Object.assign(new Error('locked'), { code, syscall: 'rename' })
      }
      rename(from, to)
    })
    await expect(service.remove('opencode', id)).rejects.toThrow('Close it, then try again.')
    expect(service.list('opencode')).toEqual(before)
    expect(existsSync(credentialsPath)).toBe(true)
  }
)

it('keeps a saved login while a terminal uses it', async () => {
  const { id, metadataPath, before, credentialsPath } = interruptedRemoval('opencode')
  writeFileSync(metadataPath, JSON.stringify(before))
  const provider = {
    listProcesses: async () => [{ id: 'term', cwd: '', title: '', openCodeProfileId: id }]
  }
  const service = new ManagedDataAccountService(storage)
  await expect(
    service.remove('opencode', id, (key) => checkOpenCodeTerminals(provider, key, () => 'Build'))
  ).rejects.toThrow('Build')
  expect(existsSync(credentialsPath)).toBe(true)
})

it('keeps the account if loading saved chats fails before removal', async () => {
  const { id, metadataPath, before, credentialsPath } = interruptedRemoval('opencode')
  writeFileSync(metadataPath, JSON.stringify(before))
  vi.spyOn(paths, 'getProfileUserDataPath').mockReturnValue(root)
  writeFileSync(join(root, 'agent-session-domain.db'), '')
  const service = new ManagedDataAccountService(storage)
  const runtime = new OrcaRuntimeService()
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockRejectedValue(
    new Error('Chat store failed to open')
  )
  vi.spyOn(runtime.parts.host.accounts, 'removeData').mockImplementation(() =>
    service.remove('opencode', id)
  )
  const remove = eraseRpcMethods(DATA_ACCOUNT_METHODS).find(
    (m) => m.name === 'accounts.removeData'
  )!
  await expect(
    remove.handler({ provider: 'opencode', accountId: id }, { runtime })
  ).rejects.toThrow('Chat store failed to open')
  expect(existsSync(credentialsPath)).toBe(true)
})

describe('interrupted managed account removal recovery', () => {
  it('preserves registered profiles, their markers and quarantines, and unmarked directories', async () => {
    const fixture = interruptedRemoval()
    expect(writeSecureFile(fixture.metadataPath, JSON.stringify(fixture.before))).toBe(true)
    const pendingDirectory = join(fixture.providerRoot, '.pending-delete', fixture.id)
    const unmarked = join(fixture.providerRoot, randomUUID())
    mkdirSync(pendingDirectory, { recursive: true })
    mkdirSync(unmarked)
    writeFileSync(join(unmarked, 'private-data'), 'unregistered-is-not-removal-evidence')
    const marker = readFileSync(fixture.rollbackPath)
    const restarted = new ManagedDataAccountService(storage)
    await restarted.select('devin', fixture.id)
    expect(readFileSync(fixture.credentialsPath, 'utf8')).toBe('private-test-only-credential')
    expect(readFileSync(fixture.rollbackPath)).toEqual(marker)
    expect(existsSync(pendingDirectory)).toBe(true)
    expect(readFileSync(join(unmarked, 'private-data'), 'utf8')).toBe(
      'unregistered-is-not-removal-evidence'
    )
    expect(restarted.list('devin')).toEqual(fixture.before)
  })

  it.skipIf(process.platform === 'win32')(
    'rejects a profile symlink without touching its target',
    async () => {
      const fixture = interruptedRemoval()
      const target = join(root, 'outside-profile')
      mkdirSync(target)
      writeFileSync(join(target, 'private-data'), 'outside-private-test-data')
      rmSync(fixture.directory, { recursive: true })
      symlinkSync(target, fixture.directory)
      const restarted = new ManagedDataAccountService(storage)
      await finishStartup(restarted)
      expect(readFileSync(join(target, 'private-data'), 'utf8')).toBe('outside-private-test-data')
      expect(existsSync(fixture.rollbackPath)).toBe(true)
    }
  )
})

it('requires a readable list and completed removal even if a terminal recreates the folder', async () => {
  const service = new ManagedDataAccountService(storage)
  const { id, metadataPath, directory, before, rollbackPath } = interruptedRemoval('opencode')
  expect(service.openCodeProfileStatus(id)).toBe('unknown')
  rmSync(directory, { recursive: true })
  writeFileSync(metadataPath, '{')
  expect(service.openCodeProfileStatus(id)).toBe('unknown')
  rmSync(metadataPath)
  expect(service.openCodeProfileStatus(id)).toBe('unknown')
  writeFileSync(metadataPath, JSON.stringify(before))
  expect(service.openCodeProfileStatus(id.toUpperCase())).toBe('present')
  writeFileSync(metadataPath, JSON.stringify({ accounts: [], activeAccountId: null }))
  expect(service.openCodeProfileStatus(id)).toBe('unknown')
  rmSync(rollbackPath)
  mkdirSync(directory)
  expect(service.openCodeProfileStatus(id)).toBe('removed')
})
