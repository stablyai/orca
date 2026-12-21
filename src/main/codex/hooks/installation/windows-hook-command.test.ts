import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { createServer } from 'node:http'
import { runProcess } from '@orca/process-host'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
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
      if (realpathSync(root) === realpathSync(homedir())) {
        throw new Error('Refusing to use real home directory')
      }
      const home = join(root, "测试 사용자 O'Brien")
      mkdirSync(home)
      const scriptPath = join(home, 'codex-hook.cmd')
      writeFileSync(scriptPath, getManagedScript())
      const endpointDirectory = join(home, 'endpoint %ORCA_HOOK_TEST_PATH% !')
      mkdirSync(endpointDirectory)
      const endpointPath = join(endpointDirectory, 'endpoint.cmd')
      const endpointMarker = join(root, 'endpoint-loaded.marker')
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
        `@echo off\r\n>"${endpointMarker}" echo loaded\r\nset ORCA_AGENT_HOOK_PORT=${address.port}\r\nset ORCA_AGENT_HOOK_TOKEN=unicode-test-token\r\n`
      )
      const env = {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !key.startsWith('ORCA_'))
        ),
        HOME: home,
        USERPROFILE: home,
        CODEX_HOME: join(home, '.codex'),
        CLAUDE_CONFIG_DIR: join(home, '.claude'),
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
      const invoke = (
        command: string,
        input: string,
        overrideEnv: Record<string, string | undefined> = env
      ) =>
        runProcess({
          program: shell,
          args: ['-NoProfile', '-Command', command],
          input,
          env: overrideEnv,
          timeoutMs: 10_000,
          terminationBarrier: true
        })
      try {
        const outsideEnv = Object.fromEntries(
          Object.entries(env).filter(([key]) => key !== 'ORCA_PANE_KEY')
        )
        const outsideResult = await invoke(getManagedCommand(scriptPath), payloads[0], outsideEnv)
        expect(outsideResult).toMatchObject({ code: 0, stdout: '', stderr: '', timedOut: false })
        expect(existsSync(endpointMarker)).toBe(false)
        expect(posts).toHaveLength(0)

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
        expect(existsSync(endpointMarker)).toBe(true)
        expect(posts).toHaveLength(CODEX_EVENTS.length)
        expect(tokens).toEqual(CODEX_EVENTS.map(() => 'unicode-test-token'))
        expect(posts.map((post) => post.get('payload')).sort()).toEqual([...payloads].sort())
        for (const post of posts) {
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
