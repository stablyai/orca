import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { orcaUserDir } from '../../credentials/orca-user-directory'
import { asLinearAgent } from '../accounts/linear-connection-choice'
import { listTeams } from '../teams/linear-team-queries'
import { addIssueComment } from '../issues/linear-issue-comments'
import { createIssue, updateIssue } from '../issues/linear-issue-mutations'
import { createProject } from '../projects/linear-project-queries'
import {
  chooseConnection,
  connectViaClaude,
  disconnect,
  getStatus,
  refuseKeyUnderClaude
} from './linear-connection'

const account = vi.hoisted(() => ({
  hasKey: true,
  disconnect: vi.fn(),
  getClients: vi.fn()
}))
vi.mock('../../credentials/orca-user-directory', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync((await import('node:path')).join(tmpdir(), 'orca-linear-choice-'))
  return { orcaUserDir: () => dir, ensureOrcaUserDir: async () => undefined }
})
vi.mock('../accounts/linear-account-client', () => ({
  ...account,
  isAuthError: () => false,
  getStatus: async () =>
    account.hasKey
      ? { connected: true, viewer: null, workspaces: [{ id: 'key-org' }] }
      : { connected: false, viewer: null, workspaces: [] }
}))
const claude = vi.hoisted(() => ({ calls: vi.fn(), works: true }))
vi.mock('./claude-linear-session', () => ({
  renewClaudeLinearSession: () => undefined,
  closeClaudeLinearSession: () => undefined,
  withClaudeLinear: async (read: (...args: unknown[]) => unknown) => {
    claude.calls()
    if (!claude.works) {
      throw new Error('Claude Code is not installed on this host.')
    }
    return read(async () => ({ teams: [] }), {
      id: 'user-1',
      workspace: {
        id: 'claude-org',
        organizationId: 'claude-org',
        organizationName: 'Example',
        displayName: 'sam',
        email: null
      }
    })
  }
}))

const file = (name: string): string => join(orcaUserDir(), name)
const shown = async (): Promise<(string | undefined)[]> =>
  ((await getStatus()).workspaces ?? []).map((workspace) => workspace.id)

beforeEach(async () => {
  vi.clearAllMocks()
  account.hasKey = false
  claude.works = true
  account.getClients.mockImplementation(async () => {
    throw new Error('read with the key')
  })
  rmSync(file('linear-connection.json'), { force: true })
  await connectViaClaude()
  account.hasKey = true
  claude.calls.mockClear()
})

it('keeps a key ahead of Claude until the user picks', async () => {
  expect(await getStatus()).toMatchObject({ connectionChoice: null })
  expect(await shown()).toEqual(['key-org'])
  account.hasKey = false
  expect(await shown()).toEqual(['claude-org'])
})

it('uses only the picked connection, and never the other when it fails', async () => {
  await chooseConnection('claude')
  expect(await shown()).toEqual(['claude-org'])
  expect(await listTeams()).toEqual([])
  claude.works = false
  await expect(listTeams()).rejects.toThrow('not installed')
  expect(account.getClients).not.toHaveBeenCalled()

  await chooseConnection('apiKey')
  account.hasKey = false
  claude.calls.mockClear()
  expect(await shown()).toEqual([])
  expect(await connectViaClaude()).toMatchObject({ ok: false })
  expect(claude.calls).not.toHaveBeenCalled()
})

it('keeps the saved key when Claude is picked or disconnected', async () => {
  await chooseConnection('claude')
  expect(await refuseKeyUnderClaude()).toMatchObject({ ok: false })
  await disconnect('claude-org')
  expect(account.disconnect).not.toHaveBeenCalled()
  await chooseConnection('apiKey')
  expect(await refuseKeyUnderClaude()).toBeNull()
  expect(await shown()).toEqual(['key-org'])
})

it('leaves agents the key when Claude is picked', async () => {
  await chooseConnection('claude')
  await expect(asLinearAgent(() => listTeams())).rejects.toThrow('read with the key')
  await asLinearAgent(() => disconnect('key-org'))
  expect(await shown()).toEqual(['claude-org'])
  account.hasKey = false
  account.getClients.mockResolvedValue([])
  expect(await asLinearAgent(() => listTeams())).toEqual([])
  expect(claude.calls).not.toHaveBeenCalled()
})

it('refuses every change when Claude is picked, without falling back to the key', async () => {
  await chooseConnection('claude')
  for (const change of [
    updateIssue('issue-1', { priority: 1 }, 'claude-org'),
    createIssue('team-1', 'Buy a can'),
    addIssueComment('issue-1', 'Done'),
    createProject({ name: 'Garden', teamIds: ['team-1'] })
  ]) {
    expect(await change).toMatchObject({
      ok: false,
      error: expect.stringContaining('nothing was changed')
    })
  }
  expect(claude.calls).not.toHaveBeenCalled()
  expect(account.getClients).not.toHaveBeenCalled()
})

it('stops instead of guessing when the saved choice cannot be read', async () => {
  await chooseConnection('claude')
  expect(JSON.parse(readFileSync(file('linear-connection.json'), 'utf-8'))).toEqual({
    choice: 'claude'
  })
  writeFileSync(file('linear-connection.json'), '{}')
  await expect(listTeams()).rejects.toThrow('not valid')
})
