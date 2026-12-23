import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dispatch } from '../dispatch/dispatch'
import { ignoresRemoteSelection } from '../dispatch/remote-selection-scope'
import { RuntimeClient } from '../runtime/client'

const CAPABILITY = 'mcp-servers.cli-approval.v1'
const DETAIL = 'https://docs.example/mcp?key=SECRET'
let cwd: string
let printed: string[]

/** A host that answers each method with the given result; `calls` is what reached it. */
function host(answers: Record<string, unknown>) {
  const client = new RuntimeClient('/mock/orca')
  const calls: [string, unknown][] = []
  vi.spyOn(client, 'call').mockImplementation(async (method: string, params?: unknown) => {
    calls.push([method, params])
    if (!(method in answers)) {
      throw new Error(`unexpected ${method}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each test gives the shape its command reads.
    return { ok: true, id: '1', _meta: { runtimeId: 'host' }, result: answers[method] as never }
  })
  const run = (command: string, flags: Record<string, string>, json = true) =>
    dispatch(['mcp', command], { client, flags: new Map(Object.entries(flags)), cwd, json })
  return { calls, run }
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'mcp-manage-'))
  printed = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => void printed.push(line))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(cwd, { recursive: true, force: true })
})

it('sends an older host, which would act at once, only the question what it can do', async () => {
  const { calls, run } = host({ 'status.get': { capabilities: ['mcp-servers.v1'] } })
  await expect(run('add', { source: 'docs-mcp' })).rejects.toMatchObject({
    code: 'incompatible_runtime'
  })
  await expect(run('remove', { name: 'docs' })).rejects.toMatchObject({
    code: 'incompatible_runtime'
  })
  expect(calls.map(([method]) => method)).toEqual(['status.get', 'status.get'])
})

it('takes keys only from a file or stdin, and repeats none it finds on the command line', async () => {
  const { calls, run } = host({})
  for (const source of [
    'DOCS_KEY=SECRET docs-mcp',
    "claude mcp add --transport http docs https://docs.example/mcp --header 'X-Key: SECRET'",
    DETAIL,
    'docs-mcp --api-key SECRET',
    'docs-mcp postgres://me:SECRET@db/x'
  ]) {
    const error = await run('add', { source }).then(
      () => null,
      (refusal: Error) => refusal
    )
    expect(error?.message, source).toContain('--file')
    expect(error?.message).not.toContain('SECRET')
  }
  expect(calls).toEqual([])
})

it('sends a file’s text whole and prints no address or key back', async () => {
  const text = `{"mcpServers":{"docs":{"url":"${DETAIL}","headers":{"X-Key":"SECRET"}}}}`
  writeFileSync(join(cwd, 'server.json'), text)
  const added = {
    id: 'server-1',
    name: 'docs',
    transport: 'http',
    detail: DETAIL,
    remote: false,
    signIn: { state: 'signed-out' },
    agentsOff: ['codex'],
    workspaces: { later: false, on: ['repo-1', 'folder:notes'], off: [] },
    sharedProcess: false
  }
  const { calls, run } = host({
    'status.get': { capabilities: [CAPABILITY] },
    'repo.list': { repos: [{ id: 'repo-1', displayName: 'website' }] },
    'folderWorkspace.list': { folderWorkspaces: [{ id: 'notes', name: 'Notes' }] },
    'mcpServers.add': { server: added, servers: [added] }
  })
  const flags = { file: 'server.json', projects: 'website,Notes', 'agents-off': 'codex' }
  await run('add', { ...flags, approve: 'add1-x' })
  await run('add', flags, false)
  expect(calls.find(([method]) => method === 'mcpServers.add')?.[1]).toMatchObject({
    source: text,
    agentsOff: ['codex'],
    workspaces: { later: false, on: ['repo-1', 'folder:notes'], off: [] },
    approve: 'add1-x'
  })
  expect(printed.join('\n')).toContain('docs')
  expect(printed.join('\n')).not.toMatch(/SECRET|example/)
})

it('refuses a project it can’t pin to one, instead of adding for all', async () => {
  const { calls, run } = host({
    'status.get': { capabilities: [CAPABILITY] },
    'repo.list': {
      repos: [
        { id: 'repo-1', displayName: 'website' },
        { id: 'repo-2', displayName: 'website' }
      ]
    },
    'folderWorkspace.list': { folderWorkspaces: [] }
  })
  await expect(run('add', { source: 'docs-mcp', projects: 'websit' })).rejects.toThrow('websit')
  await expect(run('add', { source: 'docs-mcp', projects: 'website' })).rejects.toThrow('repo-2')
  expect(calls.map(([method]) => method)).not.toContain('mcpServers.add')
})

it('reaches the paired host --environment names, while the agents’ bridges stay on this one', () => {
  for (const command of ['add', 'remove', 'rm', 'list']) {
    expect(ignoresRemoteSelection(['mcp', command]), command).toBe(false)
  }
  for (const command of ['connect', 'exec', 'env']) {
    expect(ignoresRemoteSelection(['mcp', command]), command).toBe(true)
  }
})
