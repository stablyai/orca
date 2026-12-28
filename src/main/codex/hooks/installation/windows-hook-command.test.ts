import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { createServer } from 'node:http'
import { runProcess } from '@orca/process-host'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { CODEX_EVENTS } from '../definitions/codex-hook-definition'
import { buildCodexHookCommand as getManagedCommand } from '../definitions/codex-hook-command-form'
import { getManagedScript } from '../definitions/codex-hook-script'

vi.mock('electron', () => ({ app: { getPath: () => process.cwd() } }))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const windowsPowerShell = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
)
const windowsPwsh = (process.env.PATH ?? '')
  .split(delimiter)
  .map((directory) => join(directory, 'pwsh.exe'))
  .find((file) => existsSync(file))

describe.skipIf(process.platform !== 'win32')('Codex hook delivery through PowerShell', () => {
  it.each([windowsPowerShell, ...(windowsPwsh ? [windowsPwsh] : [])])(
    'delivers all eight events exactly once from a Unicode profile through %s',
    async (shell) => {
      const root = mkdtempSync(join(tmpdir(), 'orca-codex-cjk-'))
      const home = join(root, "测试 사용자 O'Brien")
      mkdirSync(home)
      const scriptPath = join(home, 'codex-hook.cmd')
      writeFileSync(scriptPath, getManagedScript())
      const endpointDirectory = join(home, 'endpoint %ORCA_HOOK_TEST_PATH% !')
      mkdirSync(endpointDirectory)
      const endpointPath = join(endpointDirectory, 'endpoint.cmd')
      const posts: URLSearchParams[] = []
      const tokens: unknown[] = []
      const server = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk) => chunks.push(chunk))
        req.on('end', () => {
          tokens.push(req.headers['x-orca-agent-hook-token'])
          posts.push(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))
          res.writeHead(204).end()
        })
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Missing listener port')
      }
      writeFileSync(
        endpointPath,
        `@echo off\r\nset ORCA_AGENT_HOOK_PORT=${address.port}\r\nset ORCA_AGENT_HOOK_TOKEN=unicode-test-token\r\n`
      )
      const env = {
        ...Object.fromEntries(
          Object.entries(process.env).filter(
            ([key]) => !key.startsWith('ORCA_') && key !== 'CODEX_THREAD_ID'
          )
        ),
        CODEX_HOME: home,
        ORCA_BACKGROUND_LAUNCH: '1',
        ORCA_AGENT_HOOK_PORT: '1',
        ORCA_AGENT_HOOK_TOKEN: 'stale-token',
        ORCA_AGENT_HOOK_ENDPOINT: endpointPath,
        ORCA_HOOK_TEST_PATH: 'another-directory',
        ORCA_PANE_KEY: 'unicode-tab:unicode-leaf',
        ORCA_WORKTREE_ID: 'C:\\folder workspace\\测试 & repo'
      }
      const payloads = CODEX_EVENTS.map((hook_event_name) =>
        JSON.stringify({
          hook_event_name,
          prompt: '测试 한국어 😀 " \\ \n & %PATH% ! $HOME '.repeat(7000)
        })
      )
      const invoke = (command: string, input: string) =>
        runProcess({
          program: shell,
          args: ['-NoProfile', '-Command', command],
          input,
          env,
          timeoutMs: 10_000,
          terminationBarrier: true
        })
      try {
        for (let offset = 0; offset < payloads.length; offset += 4) {
          const results = await Promise.all(
            payloads
              .slice(offset, offset + 4)
              .map((payload) => invoke(getManagedCommand(scriptPath), payload))
          )
          for (const result of results) {
            expect(result).toMatchObject({ code: 0, stdout: '', stderr: '', timedOut: false })
          }
        }
        expect(posts).toHaveLength(CODEX_EVENTS.length)
        expect(tokens).toEqual(CODEX_EVENTS.map(() => 'unicode-test-token'))
        expect(posts.map((post) => post.get('payload')).sort()).toEqual([...payloads].sort())
        for (const post of posts) {
          expect(post.get('codexHome')).toBe(home)
          expect(post.get('paneKey')).toBe(env.ORCA_PANE_KEY)
          expect(post.get('worktreeId')).toBe(env.ORCA_WORKTREE_ID)
        }
        await new Promise<void>((resolve) => server.close(() => resolve()))
        expect(await invoke(getManagedCommand(scriptPath), payloads[0])).toMatchObject({
          code: 0,
          stdout: '',
          stderr: '',
          timedOut: false
        })
        rmSync(scriptPath)
        const missing = await invoke(getManagedCommand(scriptPath), payloads[0])
        expect(missing.timedOut).toBe(false)
        expect(missing.code).not.toBe(0)
        expect(posts).toHaveLength(CODEX_EVENTS.length)
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()))
        await removeTree(root)
      }
    },
    30_000
  )
})

// A nested Codex's report would make the pane resume that conversation instead of the user's.
it("reports a pane's own Codex but not one started by its shell command", async () => {
  const windows = process.platform === 'win32'
  const root = mkdtempSync(join(tmpdir(), 'orca-codex-nested-'))
  const script = join(root, windows ? 'codex-hook.cmd' : 'codex-hook.sh')
  writeFileSync(script, getManagedScript())
  let posts = 0
  const server = createServer((request, response) => {
    posts += 1
    request.resume().on('end', () => response.writeHead(204).end())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing listener port')
  }
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const run = (env: NodeJS.ProcessEnv) =>
    runProcess({
      program: windows ? join(systemRoot, 'System32', 'cmd.exe') : '/bin/sh',
      args: windows ? ['/d', '/v:off', '/c', '@"%ORCA_TEST_HOOK%"'] : [script],
      windowsVerbatimArguments: windows,
      env: {
        ...(windows ? { SystemRoot: systemRoot } : { PATH: '/usr/bin:/bin' }),
        ORCA_TEST_HOOK: script,
        ORCA_AGENT_HOOK_PORT: String(address.port),
        ORCA_AGENT_HOOK_TOKEN: 'fixture-token',
        ORCA_PANE_KEY: 'fixture-pane',
        ...env
      },
      input: '{"session_id":"any"}',
      timeoutMs: 10_000,
      terminationBarrier: true
    })
  try {
    expect(await run({})).toMatchObject({ code: 0, timedOut: false })
    expect(posts).toBe(1)
    expect(await run({ CODEX_THREAD_ID: 'parent' })).toMatchObject({ code: 0, timedOut: false })
    expect(posts).toBe(1)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await removeTree(root)
  }
}, 30_000)
