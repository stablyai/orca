import { execFile } from 'node:child_process'
import * as fs from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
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

it('refreshes stale Windows TUI slots without creating files, preserves safe orphans/siblings, and respects cancellation', async () => {
  const prevPlatform = process.platform
  const prevRoot = process.env.SystemRoot
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  process.env.SystemRoot = 'C:\\Windows'
  const dir = fs.mkdtempSync(join(tmpdir(), 'orca-agy-tui-refresh-'))
  try {
    const settingsPath = join(dir, 'settings.json')
    const scriptPath = join(dir, 'antigravity-tui-state.cmd')
    const quotedTui =
      'C:\\Windows\\System32\\cmd.exe /d /v:off /c "if exist C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd (call C:\\Users\\alice\\.orca\\agent-hooks\\antigravity-tui-state.cmd 2>nul || exit /b 0)"'
    const hourlyEncTui =
      'C:\\Windows\\System32\\cmd.exe /d /v:off /c (if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE exit 0) ^& C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -EncodedCommand JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIABpAGYAIAAoAC0AbgBvAHQAIAAoACQAZQBuAHYAOgBPAFIAQwBBAF8AUABBAE4ARQBfAEsARQBZACAALQBvAHIAIAAkAGUAbgB2ADoATwBSAEMAQQBfAEEARwBFAE4AVABfAFAAQQBOAEUAKQApACAAewAgAGUAeABpAHQAIAAwACAAfQA7ACAAdAByAHkAIAB7ACAAUwBlAHQALQBFAHgAZQBjAHUAdABpAG8AbgBQAG8AbABpAGMAeQAgAC0AUwBjAG8AcABlACAAUAByAG8AYwBlAHMAcwAgAC0ARQB4AGUAYwB1AHQAaQBvAG4AUABvAGwAaQBjAHkAIABCAHkAcABhAHMAcwAgAC0ARgBvAHIAYwBlACAALQBFAHIAcgBvAHIAQQBjAHQAaQBvAG4AIABTAGkAbABlAG4AdABsAHkAQwBvAG4AdABpAG4AdQBlACAAfQAgAGMAYQB0AGMAaAAgAHsAfQA7ACAAaQBmACAAKABUAGUAcwB0AC0AUABhAHQAaAAgAC0ATABpAHQAZQByAGEAbABQAGEAdABoACAAJwBDADoAXABVAHMAZQByAHMAXABKAGEAbgBlACAARABvAGUAXAAuAG8AcgBjAGEAXABhAGcAZQBuAHQALQBoAG8AbwBrAHMAXABhAG4AdABpAGcAcgBhAHYAaQB0AHkALQB0AHUAaQAtAHMAdABhAHQAZQAuAGMAbQBkACcAIAAtAFAAYQB0AGgAVAB5AHAAZQAgAEwAZQBhAGYAKQAgAHsAIAAmACAAJwBDADoAXABVAHMAZQByAHMAXABKAGEAbgBlACAARABvAGUAXAAuAG8AcgBjAGEAXABhAGcAZQBuAHQALQBoAG8AbwBrAHMAXABhAG4AdABpAGcAcgBhAHYAaQB0AHkALQB0AHUAaQAtAHMAdABhAHQAZQAuAGMAbQBkACcAOwAgAGUAeABpAHQAIAAkAEwAQQBTAFQARQBYAEkAVABDAE8ARABFACAAfQA7ACAAZQB4AGkAdAAgADAA'
    const safeEncOrphan =
      'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe -NoProfile -EncodedCommand JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsAIAB0AHIAeQAgAHsAIABTAGUAdAAtAEUAeABlAGMAdQB0AGkAbwBuAFAAbwBsAGkAYwB5ACAALQBTAGMAbwBwAGUAIABQAHIAbwBjAGUAcwBzACAALQBFAHgAZQBjAHUAdABpAG8AbgBQAG8AbABpAGMAeQAgAEIAeQBwAGEAcwBzACAALQBGAG8AcgBjAGUAIAAtAEUAcgByAG8AcgBBAGMAdABpAG8AbgAgAFMAaQBsAGUAbgB0AGwAeQBDAG8AbgBuAHQAaQBuAHUAZQAgAH0AIABjAGEAdABjAGgAIAB7AH0AOwAgAGkAZgAgACgAVABlAHMAdAAtAFAAYQB0AGgAIAAtAEwAaQB0AGUAcgBhAGwAUABhAHQAaAAgACcAQwA6AFwAVQBzAGUAcgBzAFwASgBhAG4AZQAgAEQAbwBlAFwALgBvAHIAYwBhAFwAYQBnAGUAbgB0AC0AaABvAG8AawBzAFwAYQBuAHQAaQBnAHIAYQB2AGkAdAB5AC0AdAB1AGkALQBzAHQAYQB0AGUALgBjAG0AZAAnACAALQBQAGEAdABoAFQAeQBwAGUAIABMAGUAYQBmACkAIAB7ACAAJgAgACcAQwA6AFwAVQBzAGUAcgBzAFwASgBhAG4AZQAgAEQAbwBlAFwALgBvAHIAYwBhAFwAYQBnAGUAbgB0AC0AaABvAG8AawBzAFwAYQBuAHQAaQBnAHIAYQB2AGkAdAB5AC0AdAB1AGkALQBzAHQAYQB0AGUALgBjAG0AZAAnADsAIABlAHgAaQB0ACAAJABMAEEAUwBUAEUAWABJAFQAQwBPAEQARQAgAH0AOwAgAGUAeABpAHQAIAAwAA='

    // Missing settings.json: refresh creates nothing.
    await tui.refreshLocalAntigravityTuiStateSettings({ settingsPath, scriptPath })
    expect(fs.existsSync(settingsPath)).toBe(false)
    expect(fs.existsSync(scriptPath)).toBe(false)

    // Cancellation stops before writing.
    const initial = `${JSON.stringify({ title: { type: 'command', command: quotedTui, extra: 1 } })}\n`
    fs.writeFileSync(settingsPath, initial)
    await tui.refreshLocalAntigravityTuiStateSettings({
      settingsPath,
      scriptPath,
      shouldContinue: () => false
    })
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(initial)

    // Missing script: repairs #73558 encoded slot while preserving siblings and custom slot; skips second write.
    fs.writeFileSync(
      settingsPath,
      `${JSON.stringify({ title: { type: 'command', command: 'echo user' }, statusLine: { type: 'command', command: hourlyEncTui, stack_with_default: true, keep: 1 } })}\n`
    )
    await tui.refreshLocalAntigravityTuiStateSettings({ settingsPath, scriptPath })
    const afterFirst = fs.readFileSync(settingsPath, 'utf8')
    const parsed = JSON.parse(afterFirst)
    expect(parsed.title).toEqual({ type: 'command', command: 'echo user' })
    expect(parsed.statusLine.stack_with_default).toBe(true)
    expect(parsed.statusLine.keep).toBe(1)
    expect(parsed.statusLine.command).not.toBe(hourlyEncTui)
    expect(fs.existsSync(scriptPath)).toBe(false)
    fs.rmSync(`${settingsPath}.bak`, { force: true })
    await tui.refreshLocalAntigravityTuiStateSettings({ settingsPath, scriptPath })
    expect(fs.existsSync(`${settingsPath}.bak`)).toBe(false)
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(afterFirst)

    // Missing script: preserves ordinary safe encoded orphan byte-for-byte.
    const safeRaw = `${JSON.stringify({ title: { type: 'command', command: safeEncOrphan } })}\n`
    fs.writeFileSync(settingsPath, safeRaw)
    await tui.refreshLocalAntigravityTuiStateSettings({ settingsPath, scriptPath })
    expect(fs.readFileSync(settingsPath, 'utf8')).toBe(safeRaw)
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: prevPlatform })
    if (prevRoot === undefined) {
      delete process.env.SystemRoot
    } else {
      process.env.SystemRoot = prevRoot
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
