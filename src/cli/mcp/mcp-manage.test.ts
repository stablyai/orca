import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dispatch } from '../dispatch/dispatch'
import { cliErrorExitCode } from '../output/cli-exit-code'
import { ignoresRemoteSelection } from '../dispatch/remote-selection-scope'
import { main } from '../index'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

const CAPABILITY = 'mcp-servers.cli-approval.v1'
const DETAIL = 'https://docs.example/mcp?key=HUSH'
const status = (hostPlatform = 'linux') => ({
  'status.get': { capabilities: [CAPABILITY], hostPlatform }
})
let cwd: string
let printed: string[]

/** A host that answers each method with the given result; `calls` is what reached it. */
function host(answers: Record<string, unknown>, client = new RuntimeClient('/mock/orca')) {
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
  vi.unstubAllEnvs()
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
  const { calls, run } = host(status())
  for (const source of [
    'DOCS_KEY=HUSH docs-mcp',
    "claude mcp add --transport http docs https://docs.example/mcp --header 'X-Key: HUSH'",
    DETAIL,
    'docs-mcp --api-key HUSH',
    'docs-mcp postgres://me:HUSH@db/x',
    `docs-mcp "https://docs.example/a'b?sig=HUSH"`,
    'docs-mcp --header=X-Team:HUSH',
    '{"mcpServers":{"docs":{"command":"docs"},"old":{"type":"sse","url":"https://x/?k=HUSH"}}}'
  ]) {
    const error = await run('add', { source }).then(
      () => null,
      (refusal: Error) => refusal
    )
    expect(error?.message, source).toContain('--file')
    expect(error?.message).not.toContain('HUSH')
  }
  await expect(run('add', { source: 'docs-mcp --api-key HUSH' })).rejects.toThrow('argument 2')
  expect(new Set(calls.map(([method]) => method))).toEqual(new Set(['status.get']))
})

it('refuses a start command typed without quotes and repeats no word; in quotes it goes to the host', async () => {
  for (const name of ['ORCA_ENVIRONMENT', 'ORCA_PAIRING_CODE', 'ORCA_TERMINAL_HANDLE']) {
    vi.stubEnv(name, undefined)
  }
  vi.stubEnv('ORCA_SESSION_TOOL_TOKEN', undefined)
  vi.stubEnv('ORCA_USER_DATA_PATH', cwd)
  vi.spyOn(console, 'error').mockImplementation((line: string) => void printed.push(line))
  const { calls } = host(
    { ...status(), 'mcpServers.add': { servers: [] } },
    RuntimeClient.prototype
  )
  const priorExitCode = process.exitCode
  try {
    for (const words of [
      ['add', 'npx', 'docs-mcp', '-eTOKEN=HUSH'],
      ['add', '--', 'npx', 'docs-mcp', '--api-key', 'HUSH'],
      ['add', '--name', 'docs', '--', 'npx docs-mcp', '--approve', 'HUSH'],
      ['remove', 'docs', 'HUSH'],
      ['rm', '--', 'docs', 'HUSH']
    ]) {
      for (const argv of [
        ['mcp', ...words],
        ['--json', 'mcp', ...words]
      ]) {
        printed = []
        await main(argv, cwd)
        expect(printed.join(), argv.join(' ')).toContain('in quotes')
        expect(printed.join()).not.toMatch(/HUSH|docs/)
      }
    }
    expect(calls).toEqual([])
    await main(['mcp', 'add', '--', 'npx docs-mcp'], cwd)
    expect(calls.at(-1)).toMatchObject(['mcpServers.add', { source: 'npx docs-mcp' }])
  } finally {
    process.exitCode = priorExitCode
  }
})

it('reads a start command as the host it is for will', async () => {
  const source = String.raw`"C:\Program Files\docs\srv.exe" --dir C:\data\ `.trim()
  const windows = host({ ...status('win32'), 'mcpServers.add': { servers: [] } })
  await windows.run('add', { source })
  expect(windows.calls.at(-1)).toMatchObject(['mcpServers.add', { source }])
  const linux = host(status('linux'))
  await expect(linux.run('add', { source })).rejects.toThrow()
  expect(linux.calls.map(([method]) => method)).toEqual(['status.get'])
})

it('sends no file that is empty, too large or not UTF-8, which would save a damaged key', async () => {
  const { calls, run } = host(status())
  for (const bytes of [' \n', 'x'.repeat(65_537), Buffer.from('K\u00e9Y=1 docs-mcp', 'latin1')]) {
    writeFileSync(join(cwd, 'server.txt'), bytes)
    await expect(run('add', { file: 'server.txt' })).rejects.toThrow('server.txt')
  }
  expect(calls.map(([method]) => method)).not.toContain('mcpServers.add')
})

it('ends a stop with exit code 3, so a script can tell it from a failure', () => {
  const stopped = new RuntimeClientError('approval_required', 'stop')
  expect([cliErrorExitCode(stopped, ['mcp', 'add']), cliErrorExitCode(stopped, ['repo'])]).toEqual([
    3, 1
  ])
})

it('sends a file’s text whole and prints no address or key back', async () => {
  const text = `{"mcpServers":{"docs":{"url":"${DETAIL}","headers":{"X-Key":"HUSH"}}}}`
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
    ...status(),
    'repo.list': { repos: [{ id: 'repo-1', displayName: 'website' }] },
    'folderWorkspace.list': { folderWorkspaces: [{ id: 'notes', name: 'Notes' }] },
    'mcpServers.add': { server: added, servers: [added] }
  })
  vi.stubEnv('ORCA_AGENT_SESSION_ID', 'chat-1')
  const flags = { file: 'server.json', projects: 'website,Notes', 'agents-off': 'codex' }
  await run('add', { ...flags, approve: 'add1-x' })
  await run('add', flags, false)
  expect(calls.find(([method]) => method === 'mcpServers.add')?.[1]).toMatchObject({
    source: text,
    agentsOff: ['codex'],
    workspaces: { later: false, on: ['repo-1', 'folder:notes'], off: [] },
    approve: 'add1-x',
    // What the host refuses a bot's read-only run by.
    callerSessionId: 'chat-1'
  })
  expect(printed.join('\n')).toContain('docs')
  expect(printed.join('\n')).not.toMatch(/HUSH|example/)
})

it('refuses a project it can’t pin to one, instead of adding for all', async () => {
  const { calls, run } = host({
    ...status(),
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
