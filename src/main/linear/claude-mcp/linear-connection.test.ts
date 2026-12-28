import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { orcaUserDir } from '../../credentials/orca-user-directory'
import { asLinearAgent } from '../accounts/linear-connection-choice'
import { getTeamStates, listTeams } from '../teams/linear-team-queries'
import { addIssueComment, getIssueComments } from '../issues/linear-issue-comments'
import { createIssue, updateIssue } from '../issues/linear-issue-mutations'
import { searchIssues } from '../issues/linear-issue-lookups'
import { listIssues } from '../issues/linear-issue-listing'
import { createProject, listProjects } from '../projects/linear-project-queries'
import {
  chooseConnection,
  connectViaClaude,
  disconnect,
  getStatus,
  refuseKeyUnderClaude,
  testConnection
} from './linear-connection'

const account = vi.hoisted(() => ({
  hasKey: true,
  disconnect: vi.fn(),
  getClients: vi.fn(),
  testConnection: vi.fn()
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
const claude = vi.hoisted(() => ({
  calls: vi.fn(),
  works: true,
  starting: Promise.resolve(),
  answer: async (_tool: string, _args: Record<string, unknown>): Promise<unknown> => ({})
}))
const signedInAs = (organizationId: string) => async () => ({
  user: { id: 'user-1', organization: { id: organizationId, name: 'Example' } }
})
vi.mock('./claude-linear-session', () => ({
  renewClaudeLinearSession: () => undefined,
  closeClaudeLinearSession: () => undefined,
  withClaudeLinear: async (read: (...args: unknown[]) => unknown) => {
    claude.calls()
    await claude.starting
    if (!claude.works) {
      throw new Error('Claude Code is not installed on this host.')
    }
    return read(claude.answer, {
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
  claude.answer = async () => ({ teams: [] })
  account.getClients.mockImplementation(async () => {
    throw new Error('read with the key')
  })
  rmSync(file('linear-connection.json'), { force: true })
  await connectViaClaude()
  // A Claude workspace is saved, but nothing is picked.
  rmSync(file('linear-connection.json'), { force: true })
  account.hasKey = true
  claude.calls.mockClear()
})

it('uses only the key or sign-in until the user picks Claude', async () => {
  account.getClients.mockResolvedValue([])
  for (const hasKey of [true, false]) {
    account.hasKey = hasKey
    expect(await getStatus()).toMatchObject({ connected: hasKey, connectionChoice: null })
    expect(await shown()).toEqual(hasKey ? ['key-org'] : [])
    expect(await listTeams()).toEqual([])
    expect(await updateIssue('issue-1', { priority: 1 })).toMatchObject({
      error: 'Not connected to Linear'
    })
    await testConnection('key-org')
    expect(account.testConnection).toHaveBeenLastCalledWith('key-org')
    await disconnect('key-org')
    expect(account.disconnect).toHaveBeenLastCalledWith('key-org')
  }
  expect(claude.calls).not.toHaveBeenCalled()
  expect(await getStatus()).toMatchObject({ connected: false, connectionChoice: null })
})

it('picks Claude when the user connects through it', async () => {
  account.hasKey = false
  await connectViaClaude()
  expect(await getStatus()).toMatchObject({ connected: true, connectionChoice: 'claude' })
  // A key that appears later does not take over.
  account.hasKey = true
  expect(await shown()).toEqual(['claude-org'])
  await disconnect('claude-org')
  expect(await getStatus()).toMatchObject({ connected: false, connectionChoice: 'claude' })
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

it('reads nothing for a workspace other than the one Claude reads', async () => {
  await chooseConnection('claude')
  expect(await listTeams('other-org')).toEqual([])
  expect(await getTeamStates('team-1', 'other-org')).toEqual([])
  expect(await searchIssues('ferns', 20, 'other-org')).toEqual([])
  expect(await listIssues('all', 20, 'other-org')).toEqual({ items: [] })
  expect(await listProjects('', 20, 'other-org')).toEqual({ items: [] })
  expect(await getIssueComments('issue-1', 'other-org')).toEqual([])
  expect(claude.calls).not.toHaveBeenCalled()
  await listTeams('claude-org')
  expect(claude.calls).toHaveBeenCalledOnce()
})

it('stops waiting for Claude when the caller gives up', async () => {
  await chooseConnection('claude')
  claude.answer = () => new Promise(() => {})
  const caller = new AbortController()
  const list = listIssues('all', 20, 'claude-org', { signal: caller.signal })
  setTimeout(() => caller.abort(new Error('gave up')), 5)
  await expect(list).rejects.toThrow('gave up')
})

it('reads every page of comments, with replies in order', async () => {
  await chooseConnection('claude')
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString()
  // Newest first, as Linear may send them.
  const threads = Array.from({ length: 120 }, (_, n) => ({
    id: `c${120 - n}`,
    createdAt: at((120 - n) * 2),
    replies: n === 0 ? [{ id: 'reply', createdAt: at(3) }] : []
  }))
  claude.answer = async (_tool, args) => {
    const { offset, limit } = JSON.parse(JSON.stringify(args)).selectByType.Issue.comments
    const items = threads.slice(offset, offset + limit)
    const page = { offset, hasMore: offset + limit < threads.length }
    return { entities: [{ comments: { page, items } }] }
  }
  const ids = (await getIssueComments('issue-1', 'claude-org')).map(({ id }) => id)
  expect(ids).toHaveLength(121)
  expect(ids.slice(0, 3)).toEqual(['c1', 'reply', 'c2'])
  claude.answer = async () => ({ entities: [] })
  await expect(getIssueComments('issue-1', 'claude-org')).rejects.toThrow('Could not read')
})

it('tests the connection with a live read and keeps the saved workspace', async () => {
  await chooseConnection('claude')
  claude.answer = signedInAs('claude-org')
  expect(await testConnection()).toMatchObject({ ok: true })
  claude.answer = async () => {
    throw new Error('signed out')
  }
  expect(await testConnection()).toMatchObject({ ok: false, error: 'signed out' })
  claude.answer = signedInAs('other-org')
  expect(await testConnection()).toMatchObject({ ok: false })
  expect(await shown()).toEqual(['claude-org'])
})

it('drops a check or read of Claude that is still running when its connection ends', async () => {
  for (const end of [() => chooseConnection('apiKey'), () => disconnect()]) {
    await chooseConnection('claude')
    await connectViaClaude()
    claude.answer = () => new Promise(() => {})
    claude.calls.mockClear()
    const list = listTeams()
    let started = (): void => {}
    claude.starting = new Promise((resolve) => (started = resolve))
    const connecting = connectViaClaude()
    const rejected = expect(list).rejects.toThrow('Not connected')
    await vi.waitFor(() => expect(claude.calls).toHaveBeenCalledTimes(2))
    await end()
    started()
    expect(await connecting).toMatchObject({ ok: false })
    await rejected
  }
  expect(await shown()).toEqual([])
})

it('does not let a connect that was still running undo a disconnect when nothing was picked', async () => {
  let started = (): void => {}
  claude.starting = new Promise((resolve) => (started = resolve))
  const connecting = connectViaClaude()
  await vi.waitFor(() => expect(claude.calls).toHaveBeenCalledOnce())
  await disconnect()
  started()
  expect(await connecting).toMatchObject({ ok: false })
  expect(await getStatus()).toMatchObject({ connectionChoice: null })
})

it('leaves the last choice standing when changes overlap', async () => {
  await chooseConnection('claude')
  await Promise.all([disconnect(), connectViaClaude(), chooseConnection('apiKey')])
  expect(await getStatus()).toMatchObject({ connectionChoice: 'apiKey' })
  await Promise.all([chooseConnection('claude'), disconnect()])
  expect(await getStatus()).toMatchObject({ connectionChoice: 'claude', connected: false })
})

it('disconnects only the workspace it was asked to', async () => {
  // The key's row was clicked just before another window picked Claude.
  await chooseConnection('claude')
  await disconnect('old-key-org')
  expect(account.disconnect).toHaveBeenLastCalledWith('old-key-org')
  expect(await shown()).toEqual(['claude-org'])

  account.disconnect.mockClear()
  await disconnect('claude-org')
  expect(await shown()).toEqual([])
  expect(account.disconnect).not.toHaveBeenCalled()
})

it('does not connect again when a disconnected Claude is only tested', async () => {
  await chooseConnection('claude')
  await disconnect()
  expect(await testConnection('claude-org')).toMatchObject({ ok: false })
  expect(await shown()).toEqual([])
  expect(claude.calls).not.toHaveBeenCalled()
})
