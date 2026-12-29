import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { writeEndpointFile } from '#shared/agent-hook-listener/transport/endpoint-publication'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import {
  isWindowsClaudeHookHelperBlocked,
  setWindowsClaudeHookHelperBlocked
} from '../../../claude/hooks/windows-hook-helper-state'
import { getManagedScript as getCodexManagedScript } from '../../../codex/hooks/definitions/codex-hook-script'
import { buildCommandCodeManagedScript } from '../../../command-code/command-code-managed-script'
import { getGrokManagedScriptPath } from '../../../grok/grok-hook-script'
import { GrokHookService } from '../../../grok/hook-service'
import { JcodeHookService } from '../../../jcode/hook-service'
import { getJcodeManagedScriptPath } from '../../../jcode/hook-settings'
import {
  getWindowsHookPostProgramPath,
  placeWindowsHookPostProgram,
  resetWindowsHookPostProgramForTesting
} from '../scripts/windows-hook-post-program'

describe.skipIf(process.platform !== 'win32')('Windows batch hook delivery', () => {
  const payload = '{"fixture":"exact ! metadata & payload"}'
  let root: string
  let server: Server
  let port: number
  let requests: URLSearchParams[]
  let tokens: (string | string[] | undefined)[]

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-hook-batch-test-'))
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('HOME', root)
    vi.stubEnv('CODEX_HOME', join(root, 'codex'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'))
    vi.stubEnv('JCODE_HOME', join(root, 'jcode'))
    requests = []
    tokens = []
    server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        requests.push(new URLSearchParams(Buffer.concat(chunks).toString()))
        tokens.push(request.headers['x-orca-agent-hook-token'])
        response.writeHead(204).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a loopback server port')
    }
    port = address.port
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    vi.unstubAllEnvs()
    await removeTree(root)
  })

  async function launch(scriptPath: string, overrides: NodeJS.ProcessEnv = {}): Promise<void> {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const result = await runProcess({
      program: join(systemRoot, 'System32', 'cmd.exe'),
      args: ['/d', '/v:off', '/c', '@"%ORCA_TEST_HOOK%"'],
      windowsVerbatimArguments: true,
      cwd: root,
      env: {
        SystemRoot: systemRoot,
        USERPROFILE: root,
        HOME: root,
        CODEX_HOME: join(root, 'codex'),
        CLAUDE_CONFIG_DIR: join(root, 'claude'),
        TEMP: root,
        TMP: root,
        ORCA_TEST_HOOK: scriptPath,
        ORCA_AGENT_HOOK_PORT: String(port),
        ORCA_AGENT_HOOK_TOKEN: 'fixture-token',
        ORCA_PANE_KEY: 'fixture-pane',
        ...overrides
      },
      input: payload,
      timeoutMs: 5000,
      terminationBarrier: true
    })
    expect(result).toMatchObject({ code: 0, stdout: '', stderr: '', timedOut: false })
  }

  it('recovers a scrubbed token from a literal percent path by port', async () => {
    const appData = join(root, 'AppData %ORCA_TEST_PATH%')
    const endpointDir = join(appData, 'orca-dev-wt', 'profile %ORCA_TEST_PATH%', 'agent-hooks')
    expect(
      writeEndpointFile(endpointDir, join(endpointDir, 'endpoint.cmd'), {
        port,
        token: 'fixture-token',
        env: 'fixture',
        version: '1'
      })
    ).toBe(true)
    const script = join(root, 'command-code.cmd')
    writeFileSync(script, buildCommandCodeManagedScript())

    await launch(script, {
      APPDATA: appData,
      ORCA_TEST_PATH: 'different folder',
      ORCA_AGENT_HOOK_TOKEN: ''
    })

    expect(requests).toHaveLength(1)
    expect(requests[0].get('payload')).toBe(payload)
  })

  it('silently skips a disappearing endpoint and delivers once with the later token', async () => {
    const appData = join(root, 'AppData')
    const staleDir = join(appData, 'orca-dev', 'agent-hooks')
    const stalePath = join(staleDir, 'endpoint.cmd')
    const liveDir = join(appData, 'orca', 'agent-hooks')
    const fields = { port, env: 'fixture', version: '1' }
    expect(writeEndpointFile(staleDir, stalePath, { ...fields, token: 'stale-token' })).toBe(true)
    expect(
      writeEndpointFile(liveDir, join(liveDir, 'endpoint.cmd'), { ...fields, token: 'later-token' })
    ).toBe(true)
    const script = join(root, 'command-code.cmd')
    const content = buildCommandCodeManagedScript()

    // Delete after the real scan selects a candidate, before its open, without a timing race.
    const selected = '  set "ORCA_COMMAND_CODE_ENDPOINT_FILE=%%~fF"'
    expect(content).toContain(selected)
    writeFileSync(
      script,
      content.replace(
        selected,
        [
          selected,
          '  if "%%~fF"=="%ORCA_TEST_STALE_ENDPOINT%" del "%%~fF"',
          '  if "%%~fF"=="%ORCA_TEST_STALE_ENDPOINT%" if exist "%%~fF" exit /b 42'
        ].join('\r\n')
      )
    )
    await launch(script, {
      APPDATA: appData,
      ORCA_AGENT_HOOK_TOKEN: '',
      ORCA_TEST_STALE_ENDPOINT: stalePath
    })

    expect(existsSync(stalePath)).toBe(false)
    expect(tokens).toEqual(['later-token'])
    expect(requests).toHaveLength(1)
    expect(requests[0].get('payload')).toBe(payload)
  })

  it('resumes a paused Grok hook only in the original Windows home', async () => {
    const home = join(root, 'Grok profile')
    const other = join(root, 'Other profile')
    vi.stubEnv('GROK_HOME', home)
    const first = new GrokHookService()
    expect(getGrokManagedScriptPath()).toBe(join(root, '.orca', 'agent-hooks', 'grok-hook.cmd'))
    expect((await first.install()).state).toBe('installed')
    await first.removeAsync()
    expect(existsSync(join(home, 'hooks', 'orca-status.json'))).toBe(false)

    const next = new GrokHookService()
    vi.stubEnv('GROK_HOME', other)
    await next.refreshManagedScripts(() => true)
    expect(existsSync(other)).toBe(false)
    vi.stubEnv('GROK_HOME', home)
    await next.refreshManagedScripts(() => true)
    expect(next.getStatus().state).toBe('installed')
    await launch(getGrokManagedScriptPath(), { GROK_HOME: home })
    expect(requests).toHaveLength(1)
    expect(requests[0].get('grokHome')).toBe(home)
    await next.remove()
    await next.refreshManagedScripts(() => true)
    expect(existsSync(join(home, 'hooks', 'orca-status.json'))).toBe(false)
  })

  it('forwards JCode metadata containing exclamation marks literally', async () => {
    expect(new JcodeHookService().install().managedHooksPresent).toBe(true)
    const worktreeId = 'C:\\folder! with !marks!'
    await launch(getJcodeManagedScriptPath(), {
      ORCA_WORKTREE_ID: worktreeId,
      ORCA_TAB_ID: 'fixture!tab',
      JCODE_HOOK_EVENT: 'post_tool',
      JCODE_HOOK_SESSION_ID: 'fixture-session',
      JCODE_HOOK_PAYLOAD: payload
    })

    expect(requests).toHaveLength(1)
    expect(requests[0].get('worktreeId')).toBe(worktreeId)
    expect(requests[0].get('tabId')).toBe('fixture!tab')
    expect(requests[0].get('payload')?.trim()).toBe(payload)
  })

  async function resolveWindowsNodeExecutable(): Promise<string> {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const whereNode = await runProcess({
      program: join(systemRoot, 'System32', 'where.exe'),
      args: ['node.exe'],
      env: process.env,
      timeoutMs: 5000,
      terminationBarrier: true
    })
    return whereNode.code === 0
      ? (whereNode.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find((line) => line.length > 0 && existsSync(line)) ?? process.execPath)
      : process.execPath
  }

  it('posts once for helper outcomes 17, 0 and missing, and zero times on a helper crash', async () => {
    const nodeExe = await resolveWindowsNodeExecutable()
    const script = join(root, 'codex-hook.cmd')
    const helperDir = join(root, 'post')
    const helperPath = join(helperDir, 'orca-agent-hook.exe')
    mkdirSync(helperDir, { recursive: true })
    writeFileSync(script, getCodexManagedScript())
    copyFileSync(nodeExe, helperPath)
    writeFileSync(
      join(root, 'post.js'),
      [
        "const http = require('node:http')",
        'const mode = process.env.ORCA_TEST_HELPER_MODE',
        "if (mode === 'crash') process.exit(-1073741819)",
        "if (mode === '0') process.exit(0)",
        "let body = ''",
        "process.stdin.setEncoding('utf8')",
        "process.stdin.on('data', (chunk) => { body += chunk })",
        "process.stdin.on('end', () => {",
        '  const form = new URLSearchParams({',
        "    paneKey: process.env.ORCA_PANE_KEY || '',",
        '    payload: body,',
        "    source: 'helper'",
        '  }).toString()',
        '  const req = http.request(',
        '    {',
        "      hostname: '127.0.0.1',",
        '      port: Number(process.env.ORCA_AGENT_HOOK_PORT),',
        '      path: `/hook/${process.argv[2]}`,',
        "      method: 'POST',",
        '      headers: {',
        "        'Content-Type': 'application/x-www-form-urlencoded',",
        "        'Content-Length': Buffer.byteLength(form),",
        "        'X-Orca-Agent-Hook-Token': process.env.ORCA_AGENT_HOOK_TOKEN || ''",
        '      }',
        '    },',
        '    (res) => {',
        '      res.resume()',
        "      res.on('end', () => process.exit(17))",
        '    }',
        '  )',
        '  req.end(form)',
        '})'
      ].join('\n')
    )

    // Exit 17: helper handled and posted the event; curl must not run a second time.
    await launch(script, { ORCA_TEST_HELPER_MODE: '17' })
    expect(requests).toHaveLength(1)
    expect(requests[0].get('source')).toBe('helper')
    expect(requests[0].get('payload')).toBe(payload)

    // Exit 0: helper declined (older helper or missing coordinates); curl posts once.
    requests.length = 0
    await launch(script, { ORCA_TEST_HELPER_MODE: '0' })
    expect(requests).toHaveLength(1)
    expect(requests[0].get('source')).toBeNull()
    expect(requests[0].get('payload')).toBe(payload)

    // Negative NTSTATUS crash: helper may have consumed stdin; curl must not post.
    requests.length = 0
    await launch(script, { ORCA_TEST_HELPER_MODE: 'crash' })
    expect(requests).toHaveLength(0)

    // Missing helper: script skips directly to curl and posts once.
    requests.length = 0
    rmSync(helperPath)
    await launch(script)
    expect(requests).toHaveLength(1)
    expect(requests[0].get('source')).toBeNull()
    expect(requests[0].get('payload')).toBe(payload)
  })

  it('never places a candidate that does not answer 17 into post\\', async () => {
    const nodeExe = await resolveWindowsNodeExecutable()
    const resourcesDir = join(root, 'resources')
    const bundledExe = join(resourcesDir, 'bin', 'orca-agent-hook.exe')
    mkdirSync(dirname(bundledExe), { recursive: true })
    copyFileSync(nodeExe, bundledExe)

    const originalResourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', {
      value: resourcesDir,
      configurable: true,
      writable: true
    })
    setWindowsClaudeHookHelperBlocked(false)
    resetWindowsHookPostProgramForTesting()
    try {
      await placeWindowsHookPostProgram()
      const targetPath = getWindowsHookPostProgramPath()
      expect(existsSync(targetPath)).toBe(false)
      const hooksDir = dirname(dirname(targetPath))
      const leftovers = existsSync(hooksDir)
        ? readdirSync(hooksDir).filter((name) => name.startsWith('.post-'))
        : []
      expect(leftovers).toEqual([])
      expect(isWindowsClaudeHookHelperBlocked()).toBe(false)
    } finally {
      resetWindowsHookPostProgramForTesting()
      if (originalResourcesPath) {
        Object.defineProperty(process, 'resourcesPath', originalResourcesPath)
      } else {
        Reflect.deleteProperty(process, 'resourcesPath')
      }
    }
  })
})
