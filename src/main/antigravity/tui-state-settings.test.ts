import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import type * as Os from 'node:os'
import type * as ScriptPath from '../agent-hooks/installation/scripts/managed-hook-script-path'
import type * as ScriptRefresh from '../agent-hooks/installation/scripts/managed-hook-script-refresh'

const testPaths = vi.hoisted((): { dir: string | null; winCmdScriptPath: string | null } => ({
  dir: null,
  winCmdScriptPath: null
}))

vi.mock('node:os', async (original) => {
  const os = await original<typeof Os>()
  return { ...os, homedir: () => testPaths.dir ?? os.homedir() }
})
vi.mock('../agent-hooks/installation/scripts/managed-hook-script-path', async (original) => {
  const mod = await original<typeof ScriptPath>()
  return {
    ...mod,
    getSharedManagedScriptPath: (fileName: string) =>
      testPaths.winCmdScriptPath && fileName === 'antigravity-tui-state.cmd'
        ? testPaths.winCmdScriptPath
        : mod.getSharedManagedScriptPath(fileName)
  }
})
vi.mock('../agent-hooks/installation/scripts/managed-hook-script-refresh', async (original) => {
  const mod = await original<typeof ScriptRefresh>()
  return {
    ...mod,
    restoreManagedScript: (
      scriptPath: string,
      content: string | Buffer,
      options?: Parameters<typeof mod.restoreManagedScript>[2]
    ) =>
      mod.restoreManagedScript(
        testPaths.dir && scriptPath === testPaths.winCmdScriptPath
          ? join(testPaths.dir, '.orca', 'agent-hooks', 'antigravity-tui-state.cmd')
          : scriptPath,
        content,
        options
      )
  }
})

import { ANTIGRAVITY_TUI_CONVERSATION_EVENT } from '../../shared/agent-hook-listener/providers/antigravity/antigravity-event-rules'
import * as tui from './tui-state-settings'

const execFileAsync = promisify(execFile)

it('applies, falls back, respects opt-out, removes cleanly, and surfaces removal write errors', async () => {
  const cmd = tui.getAntigravityTuiStatePosixCommand(
    '/u/.orca/agent-hooks/antigravity-tui-state.sh'
  )
  const apply = tui.applyManagedAntigravityTuiState
  const strip = tui.removeManagedAntigravityTuiState
  expect(tui.isManagedAntigravityTuiStateCommand(cmd)).toBe(true)
  const fresh = apply({}, cmd)
  expect(fresh.changed && fresh.installed).toBe(true)
  expect(fresh.config).toEqual({ title: { type: 'command', command: cmd } })
  expect(apply(fresh.config, cmd).changed).toBe(false)
  const userTitle = { title: { type: 'command', command: '~/t.sh' } }
  const fallback = apply(userTitle, cmd)
  expect(fallback.config).toEqual({
    ...userTitle,
    statusLine: { type: 'command', command: cmd, stack_with_default: true }
  })
  const bothUser = { ...userTitle, statusLine: { type: 'command', command: '~/s.sh' } }
  expect(apply(bothUser, cmd).installed || apply({}, cmd, { optedOut: true }).installed).toBe(false)
  expect(strip(fallback.config)).toEqual({ config: userTitle, changed: true })
  expect(strip(bothUser)).toEqual({ config: bothUser, changed: false })

  const dir = fs.mkdtempSync(join(tmpdir(), 'orca-agy-tui-rm-'))
  try {
    const settingsPath = join(dir, 'settings.json')
    const markerPath = join(dir, 'installed')
    const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'))
    fs.writeFileSync(settingsPath, JSON.stringify(fresh.config))
    fs.writeFileSync(markerPath, '')
    fs.mkdirSync(`${settingsPath}.bak`)
    const remove = () => tui.removeLocalAntigravityTuiStateSettings(settingsPath, markerPath)
    await expect(remove()).rejects.toMatchObject({ code: 'EISDIR' })
    expect([fs.existsSync(markerPath), readJson(settingsPath)]).toEqual([true, fresh.config])
    fs.rmSync(`${settingsPath}.bak`, { recursive: true, force: true })
    await remove()
    expect([fs.existsSync(markerPath), readJson(settingsPath)]).toEqual([false, {}])
    if (process.platform !== 'win32') {
      const target = join(dir, 'target.json')
      fs.writeFileSync(target, JSON.stringify(fresh.config))
      fs.rmSync(settingsPath)
      fs.symlinkSync(target, settingsPath)
      fs.writeFileSync(markerPath, '')
      await expect(remove()).rejects.toThrow(/symlink/i)
      expect([fs.existsSync(markerPath), readJson(target)]).toEqual([true, fresh.config])
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'POSIX callback stays silent, ignores 404 for dedupe, filters non-idle ticks, and posts /resume switches',
  async () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'orca-agy-tui-script-'))
    const received: URLSearchParams[] = []
    let statusCode = 404
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const c of req.setEncoding('utf8')) {
        body += c
      }
      received.push(new URLSearchParams(body))
      res.writeHead(statusCode).end()
    })
    try {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      const endpoint = join(dir, 'endpoint.sh')
      const script = join(dir, 'antigravity-tui-state.sh')
      fs.writeFileSync(endpoint, `ORCA_AGENT_HOOK_PORT=${port}\nORCA_AGENT_HOOK_TOKEN=tok\n`)
      fs.writeFileSync(script, tui.getAntigravityTuiStateScript('posix'))
      fs.chmodSync(script, 0o755)
      const env = {
        ...process.env,
        ORCA_PANE_KEY: 'tab-1:11111111-1111-4111-8111-111111111111',
        ORCA_AGENT_HOOK_ENV: 'production',
        ORCA_AGENT_HOOK_VERSION: '1',
        ORCA_AGENT_HOOK_ENDPOINT: endpoint,
        ORCA_HOOK_AGENT_PID: String(process.pid)
      }
      const send = async (agent_state: string, conversation_id: string) => {
        const p = execFileAsync('/bin/sh', [script], { env })
        p.child.stdin?.end(JSON.stringify({ agent_state, conversation_id }))
        expect((await p).stdout).toBe('')
      }
      const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      const body = (i: number) => JSON.parse(received[i]?.get('payload') ?? '{}')
      await send('working', a)
      await send('idle', '')
      expect(received).toHaveLength(0)
      await send('idle', a)
      expect(body(0)).toEqual({ conversation_id: a, agent_state: 'idle' })
      statusCode = 204
      await send('idle', a)
      await send('working', b)
      await send('idle', '')
      await send('idle', a)
      expect(received).toHaveLength(2)
      expect(received[1]?.get('hook_event_name')).toBe(ANTIGRAVITY_TUI_CONVERSATION_EVENT)
      expect(body(1)).toEqual({ conversation_id: a, agent_state: 'idle' })
      await send('idle', b)
      expect(body(2)).toEqual({ conversation_id: b, agent_state: 'idle' })
    } finally {
      await new Promise<void>((r) => server.close(() => r()))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
)

it('replaces a v1.4.319 quoted Windows title and statusLine once on normal install, and a second install skips rewriting settings.json', async () => {
  const prevPlatform = process.platform
  const prevRoot = process.env.SystemRoot
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  process.env.SystemRoot = 'C:\\Windows'
  const dir = fs.mkdtempSync(join(tmpdir(), 'orca-agy-tui-install-'))
  testPaths.dir = dir
  testPaths.winCmdScriptPath = 'C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd'
  try {
    const settingsPath = join(dir, '.gemini', 'antigravity-cli', 'settings.json')
    const quotedTui =
      'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd 2>nul || exit /b 0)"'
    const expectedTui =
      'C:\\Windows\\System32\\cmd.exe /d /v:off /c if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd 2^>nul ^|^| exit /b 0)'
    fs.mkdirSync(join(dir, '.gemini', 'antigravity-cli'), { recursive: true })

    for (const [initial, expected] of [
      [
        { title: { type: 'command', command: quotedTui } },
        { title: { type: 'command', command: expectedTui } }
      ],
      [
        {
          title: { type: 'command', command: 'echo user' },
          statusLine: { type: 'command', command: quotedTui, stack_with_default: true }
        },
        {
          title: { type: 'command', command: 'echo user' },
          statusLine: { type: 'command', command: expectedTui, stack_with_default: true }
        }
      ]
    ] as const) {
      fs.rmSync(`${settingsPath}.bak`, { force: true })
      fs.writeFileSync(settingsPath, `${JSON.stringify(initial, null, 2)}\n`)
      await tui.installLocalAntigravityTuiStateSettings({ runtimePath: 'C:\\Orca\\Orca.exe' })
      expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8'))).toEqual(expected)
      expect(fs.existsSync(`${settingsPath}.bak`)).toBe(true)

      fs.rmSync(`${settingsPath}.bak`, { force: true })
      const afterFirst = fs.readFileSync(settingsPath, 'utf8')
      await tui.installLocalAntigravityTuiStateSettings({ runtimePath: 'C:\\Orca\\Orca.exe' })
      expect(fs.existsSync(`${settingsPath}.bak`)).toBe(false)
      expect(fs.readFileSync(settingsPath, 'utf8')).toBe(afterFirst)
    }
  } finally {
    testPaths.dir = null
    testPaths.winCmdScriptPath = null
    Object.defineProperty(process, 'platform', { configurable: true, value: prevPlatform })
    if (prevRoot === undefined) {
      delete process.env.SystemRoot
    } else {
      process.env.SystemRoot = prevRoot
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
