import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getManagedScript as getAntigravityScript,
  getWindowsWrapperScript as getAntigravityWindowsWrapperScript
} from '../../../antigravity/hooks/hook-script'
import { getManagedScript as getClaudeScript } from '../../../claude/hooks/hook-script'
import { getManagedStatusLineScript } from '../../../claude/hooks/statusline-script'
import { getWindowsClaudeHookEntry } from '../../../claude/hooks/windows-hook-files'
import { getManagedScript as getCodexScript } from '../../../codex/hooks/definitions/codex-hook-script'
import { buildCommandCodeManagedScript } from '../../../command-code/command-code-managed-script'
import {
  getManagedScript as getCursorScript,
  getWindowsPromptWrapperScript as getCursorWindowsPromptWrapperScript
} from '../../../cursor/hook-script'
import { getGrokManagedScript } from '../../../grok/grok-hook-script'
import { jcodeHookService } from '../../../jcode/hook-service'
import { getJcodeManagedScriptPath } from '../../../jcode/hook-settings'
import { buildPosixHookPayloadCapture, POSIX_HOOK_STDIN_EXEC } from './hook-stdin-contract'

const REAL_HOME = realpathSync(homedir())

const ISOLATED_ENV_KEYS = [
  'HOME',
  'USERPROFILE',
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'APPDATA',
  'LOCALAPPDATA',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'DSH_HOME',
  'ZCODE_CLI_SETTINGS_FILE',
  'JCODE_HOME',
  'KIMI_CODE_HOME',
  'KIRO_HOME',
  'FACTORY_HOME_OVERRIDE',
  'TMPDIR',
  'TEMP'
] as const

function canonicalizePath(targetPath: string): string {
  const abs = resolve(targetPath)
  const tail: string[] = []
  let current = abs
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) {
      return abs
    }
    tail.unshift(basename(current))
    current = parent
  }
  return join(realpathSync(current), ...tail)
}

function assertPathInsideSandbox(targetPath: string, sandboxRoot: string, label: string): void {
  const canonicalSandbox = realpathSync(sandboxRoot)
  const resolved = canonicalizePath(targetPath)
  if (canonicalSandbox === REAL_HOME || resolved === REAL_HOME) {
    throw new Error(`Refusing to run hook script test with ${label} resolving to real home`)
  }
  const rel = relative(canonicalSandbox, resolved)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Refusing to run hook script test with ${label} outside sandbox: ${resolved}`)
  }
}

function createIsolatedSandbox(): string {
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orca-direct-scripts-')))
  assertPathInsideSandbox(sandboxRoot, sandboxRoot, 'sandboxRoot')
  return sandboxRoot
}

function buildIsolatedEnv(
  sandboxRoot: string,
  overrides: NodeJS.ProcessEnv = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: sandboxRoot,
    USERPROFILE: sandboxRoot,
    CODEX_HOME: sandboxRoot,
    CLAUDE_CONFIG_DIR: sandboxRoot,
    APPDATA: join(sandboxRoot, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(sandboxRoot, 'AppData', 'Local'),
    XDG_CONFIG_HOME: join(sandboxRoot, '.config'),
    XDG_DATA_HOME: join(sandboxRoot, '.local', 'share'),
    XDG_STATE_HOME: join(sandboxRoot, '.local', 'state'),
    XDG_CACHE_HOME: join(sandboxRoot, '.cache'),
    DSH_HOME: join(sandboxRoot, '.dsh'),
    ZCODE_CLI_SETTINGS_FILE: join(sandboxRoot, '.zcode', 'cli', 'setting.json'),
    JCODE_HOME: join(sandboxRoot, '.jcode'),
    KIMI_CODE_HOME: join(sandboxRoot, '.kimi-code'),
    KIRO_HOME: join(sandboxRoot, '.kiro'),
    FACTORY_HOME_OVERRIDE: sandboxRoot,
    TMPDIR: sandboxRoot,
    TEMP: sandboxRoot,
    ...overrides
  }
  for (const key of ISOLATED_ENV_KEYS) {
    const value = env[key]
    if (!value) {
      throw new Error(`Refusing to run hook script test with unset ${key}`)
    }
    assertPathInsideSandbox(value, sandboxRoot, key)
  }
  return env
}

async function withIsolatedHome<T>(sandboxRoot: string, run: () => T | Promise<T>): Promise<T> {
  const prevEnv: Record<string, string | undefined> = {}
  for (const key of ISOLATED_ENV_KEYS) {
    prevEnv[key] = process.env[key]
  }
  const nextEnv = buildIsolatedEnv(sandboxRoot)
  for (const key of ISOLATED_ENV_KEYS) {
    process.env[key] = nextEnv[key]
  }
  try {
    assertPathInsideSandbox(homedir(), sandboxRoot, 'os.homedir()')
    return await run()
  } finally {
    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  }
}

function expectOrderedSubstrings(
  content: string,
  first: string,
  second: string,
  label: string
): void {
  const firstIdx = content.indexOf(first)
  const secondIdx = content.indexOf(second)
  expect(firstIdx, `${label} missing expected substring: ${first}`).toBeGreaterThan(-1)
  expect(secondIdx, `${label} missing expected substring: ${second}`).toBeGreaterThan(-1)
  expect(firstIdx, `${label} expected "${first}" before "${second}"`).toBeLessThan(secondIdx)
}

function runScriptWithHeldOpenStdin(
  scriptPath: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 2000
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('/bin/sh', [scriptPath], {
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        child.kill('SIGKILL')
        reject(new Error(`Timed out waiting for ${scriptPath} to exit before stdin EOF`))
      }
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.stdin.on('error', () => {
      // Expected when the script exits before reading stdin.
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(error)
      }
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        child.stdin.destroy()
        resolvePromise({ code, stdout, stderr })
      }
    })
  })
}

function runScriptWithStdinPayload(
  scriptPath: string,
  env: NodeJS.ProcessEnv,
  payload: string,
  timeoutMs = 5000
): Promise<{
  code: number | null
  stdout: string
  stderr: string
  stdinErrorCode: string | null
}> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('/bin/sh', [scriptPath], {
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let stdinErrorCode: string | null = null
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        child.kill('SIGKILL')
        reject(new Error(`Timed out waiting for ${scriptPath} to consume stdin payload`))
      }
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      stdinErrorCode ??= error.code ?? error.message
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(error)
      }
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        resolvePromise({ code, stdout, stderr, stdinErrorCode })
      }
    })
    child.stdin.end(payload)
  })
}

describe('direct hook scripts outside Orca', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    // Leave mkdtempSync directories to OS/runner temp cleanup; never rm a home directory.
  })

  it.skipIf(process.platform === 'win32')(
    'exits each distinct POSIX reader and neutral reply before stdin, endpoint source, or helper spawn',
    async () => {
      const sandboxRoot = createIsolatedSandbox()
      const endpointTrapMarker = join(sandboxRoot, 'endpoint-sourced.marker')
      const endpointTrap = join(sandboxRoot, 'endpoint-trap.env')
      const fakeBin = join(sandboxRoot, 'fake-bin')
      const toolRanMarker = join(sandboxRoot, 'tool-ran.marker')
      mkdirSync(fakeBin, { recursive: true })
      writeFileSync(
        endpointTrap,
        `printf sourced > ${JSON.stringify(endpointTrapMarker)}\nORCA_AGENT_HOOK_PORT=4321\nORCA_AGENT_HOOK_TOKEN=trap-token\n`
      )
      for (const bin of ['curl', 'python3', 'python']) {
        const binPath = join(fakeBin, bin)
        writeFileSync(
          binPath,
          `#!/bin/sh\nprintf ${bin} > ${JSON.stringify(toolRanMarker)}\nexit 99\n`
        )
        chmodSync(binPath, 0o755)
      }

      const claudePath = join(sandboxRoot, 'claude-hook.sh')
      const cursorPath = join(sandboxRoot, 'cursor-hook.sh')
      const antigravityPath = join(sandboxRoot, 'antigravity-hook.sh')
      const grokPath = join(sandboxRoot, 'grok-hook.sh')
      const statuslinePath = join(sandboxRoot, 'claude-statusline.sh')
      writeFileSync(claudePath, getClaudeScript('posix', { decidesPreToolUse: true }), {
        mode: 0o755
      })
      writeFileSync(cursorPath, getCursorScript('posix'), { mode: 0o755 })
      writeFileSync(antigravityPath, getAntigravityScript('posix'), { mode: 0o755 })
      writeFileSync(grokPath, getGrokManagedScript('posix'), { mode: 0o755 })
      writeFileSync(statuslinePath, getManagedStatusLineScript('posix'), { mode: 0o755 })

      // Refresh a stale jcode script inside the isolated home via the existing public service API.
      const jcodePath = await withIsolatedHome(sandboxRoot, async () => {
        const scriptPath = getJcodeManagedScriptPath()
        assertPathInsideSandbox(scriptPath, sandboxRoot, 'jcodeScriptPath')
        mkdirSync(dirname(scriptPath), { recursive: true })
        writeFileSync(scriptPath, '#!/bin/sh\n# stale pre-guard script\nexit 0\n', {
          mode: 0o755
        })
        await jcodeHookService.refreshManagedScripts()
        return scriptPath
      })

      const baseOutsideEnv: NodeJS.ProcessEnv = {
        PATH: `${fakeBin}:/usr/bin:/bin`,
        ORCA_AGENT_HOOK_ENDPOINT: endpointTrap,
        ORCA_AGENT_HOOK_PORT: '4321',
        ORCA_AGENT_HOOK_TOKEN: 'outside-token',
        ORCA_AGENT_HOOK_ENV: 'production',
        ORCA_AGENT_HOOK_VERSION: '1'
      }

      const cases: {
        name: string
        path: string
        expectedStdout: string
        extraEnv?: NodeJS.ProcessEnv
      }[] = [
        // exec-cat reader + {} reply + scrub-safe alias empty pane key
        {
          name: 'claude-exec-cat',
          path: claudePath,
          expectedStdout: '{}\n',
          extraEnv: { ORCA_PANE_KEY: '' }
        },
        // default cat reader + dynamic neutral reply + empty alias outside Orca
        {
          name: 'cursor-before-submit',
          path: cursorPath,
          expectedStdout: '{"continue":true}\n',
          extraEnv: {
            ORCA_CURSOR_HOOK_RESPONSE: '{"continue":true}',
            ORCA_AGENT_PANE: ''
          }
        },
        // bounded cat+watchdog reader + event-switched replies
        {
          name: 'antigravity-stop',
          path: antigravityPath,
          expectedStdout: '{"decision":""}\n',
          extraEnv: { ORCA_ANTIGRAVITY_EVENT: 'Stop' }
        },
        {
          name: 'antigravity-pre-tool',
          path: antigravityPath,
          expectedStdout: '',
          extraEnv: { ORCA_ANTIGRAVITY_EVENT: 'PreToolUse' }
        },
        {
          name: 'antigravity-post-tool',
          path: antigravityPath,
          expectedStdout: '{}\n',
          extraEnv: { ORCA_ANTIGRAVITY_EVENT: 'PostToolUse' }
        },
        // python JSON stdin reader prelude + silent reply
        { name: 'grok-json-stdin', path: grokPath, expectedStdout: '' },
        // builtin while-read loop + silent reply
        { name: 'claude-statusline-read-loop', path: statuslinePath, expectedStdout: '' },
        // refreshed jcode pre_tool drain + endpoint source + silent reply
        {
          name: 'jcode-pre-tool-drain',
          path: jcodePath,
          expectedStdout: '',
          extraEnv: { JCODE_HOOK_EVENT: 'pre_tool', JCODE_HOOK_PAYLOAD: '{"tool":"bash"}' }
        }
      ]

      for (const entry of cases) {
        const env = buildIsolatedEnv(sandboxRoot, { ...baseOutsideEnv, ...entry.extraEnv })
        const result = await runScriptWithHeldOpenStdin(entry.path, env)
        expect(result.code, `${entry.name} stderr: ${result.stderr}`).toBe(0)
        expect(result.stdout, entry.name).toBe(entry.expectedStdout)
        expect(result.stderr, entry.name).toBe('')
      }

      expect(existsSync(endpointTrapMarker)).toBe(false)
      expect(existsSync(toolRanMarker)).toBe(false)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'drains >64 KB stdin without posting when only ORCA_AGENT_PANE is set',
    async () => {
      const sandboxRoot = createIsolatedSandbox()
      const fakeBin = join(sandboxRoot, 'fake-bin')
      const curlRanMarker = join(sandboxRoot, 'curl-ran.marker')
      mkdirSync(fakeBin, { recursive: true })
      const fakeCurlPath = join(fakeBin, 'curl')
      writeFileSync(
        fakeCurlPath,
        `#!/bin/sh\nprintf curl > ${JSON.stringify(curlRanMarker)}\nexit 99\n`
      )
      chmodSync(fakeCurlPath, 0o755)

      const cursorPath = join(sandboxRoot, 'cursor-hook.sh')
      const statuslinePath = join(sandboxRoot, 'claude-statusline.sh')
      writeFileSync(cursorPath, getCursorScript('posix'), { mode: 0o755 })
      writeFileSync(statuslinePath, getManagedStatusLineScript('posix'), { mode: 0o755 })

      const jcodePath = await withIsolatedHome(sandboxRoot, async () => {
        const scriptPath = getJcodeManagedScriptPath()
        assertPathInsideSandbox(scriptPath, sandboxRoot, 'jcodeScriptPath')
        mkdirSync(dirname(scriptPath), { recursive: true })
        writeFileSync(scriptPath, '#!/bin/sh\n# stale pre-guard script\nexit 0\n', {
          mode: 0o755
        })
        await jcodeHookService.refreshManagedScripts()
        return scriptPath
      })

      const largePayload = `{"rate_limits":{},"pad":"${'x'.repeat(256 * 1024)}"}\n`
      const baseAliasOnlyEnv: NodeJS.ProcessEnv = {
        PATH: `${fakeBin}:/usr/bin:/bin`,
        ORCA_AGENT_PANE: 'alias-only-pane',
        ORCA_AGENT_HOOK_PORT: '4321',
        ORCA_AGENT_HOOK_TOKEN: 'alias-token',
        ORCA_AGENT_HOOK_ENV: 'production',
        ORCA_AGENT_HOOK_VERSION: '1'
      }

      const cases: {
        name: string
        path: string
        expectedStdout: string
        extraEnv?: NodeJS.ProcessEnv
      }[] = [
        {
          name: 'cursor-payload-capture',
          path: cursorPath,
          expectedStdout: '{"continue":true}\n',
          extraEnv: { ORCA_CURSOR_HOOK_RESPONSE: '{"continue":true}' }
        },
        {
          name: 'jcode-pre-tool-drain',
          path: jcodePath,
          expectedStdout: '',
          extraEnv: { JCODE_HOOK_EVENT: 'pre_tool', JCODE_HOOK_PAYLOAD: '{"tool":"bash"}' }
        },
        {
          name: 'claude-statusline-read-loop',
          path: statuslinePath,
          expectedStdout: ''
        }
      ]

      for (const entry of cases) {
        const env = buildIsolatedEnv(sandboxRoot, { ...baseAliasOnlyEnv, ...entry.extraEnv })
        const result = await runScriptWithStdinPayload(entry.path, env, largePayload)
        expect(result.stdinErrorCode, `${entry.name} unexpectedly hit broken pipe`).toBeNull()
        expect(result.code, `${entry.name} stderr: ${result.stderr}`).toBe(0)
        expect(result.stdout, entry.name).toBe(entry.expectedStdout)
        expect(result.stderr, entry.name).toBe('')
      }

      expect(existsSync(curlRanMarker)).toBe(false)
    }
  )

  it('keeps Claude Windows entry alias admission for dispatch while requiring canonical ORCA_PANE_KEY at missing_impl', () => {
    const claudeEntry = getWindowsClaudeHookEntry()
    expectOrderedSubstrings(
      claudeEntry,
      'if not defined ORCA_PANE_KEY if not defined ORCA_AGENT_PANE (echo {}& exit /b 0)',
      'if not exist "%ORCA_CLAUDE_HOOK_IMPL%" goto :missing_impl',
      'claude windows entry early exit'
    )
    expectOrderedSubstrings(
      claudeEntry,
      'if not exist "%ORCA_CLAUDE_HOOK_IMPL%" goto :missing_impl',
      '"%ORCA_CLAUDE_HOOK_IMPL%"',
      'claude windows entry dispatch'
    )

    const missingImplIdx = claudeEntry.indexOf(':missing_impl')
    expect(missingImplIdx).toBeGreaterThan(-1)
    const missingImplSection = claudeEntry.slice(missingImplIdx)
    expectOrderedSubstrings(
      missingImplSection,
      'echo {}',
      'if "%ORCA_PANE_KEY%"=="" exit /b 0',
      'claude windows missing_impl canonical pane guard'
    )
    expectOrderedSubstrings(
      missingImplSection,
      'if "%ORCA_PANE_KEY%"=="" exit /b 0',
      '"%SystemRoot%\\System32\\more.com" >nul 2>nul',
      'claude windows missing_impl drain guard'
    )
    expect(missingImplSection).not.toContain('ORCA_AGENT_PANE')
  })

  it('orders Windows .cmd pane guards before endpoint load and core wrapper dispatch', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')

    const endpointLoadLine =
      'if defined ORCA_AGENT_HOOK_ENDPOINT if exist "%ORCA_AGENT_HOOK_ENDPOINT%" call "%%ORCA_AGENT_HOOK_ENDPOINT%%" 2>nul'

    const claudeImpl = getClaudeScript('local')
    expectOrderedSubstrings(
      claudeImpl,
      'if not defined ORCA_PANE_KEY if defined ORCA_AGENT_PANE',
      'if not defined ORCA_PANE_KEY exit /b 0',
      'claude windows impl alias restore'
    )
    expectOrderedSubstrings(
      claudeImpl,
      'if not defined ORCA_PANE_KEY exit /b 0',
      endpointLoadLine,
      'claude windows impl early exit'
    )
    expect(claudeImpl).not.toContain('if "%ORCA_PANE_KEY%"=="" exit /b 0')

    expectOrderedSubstrings(
      getAntigravityWindowsWrapperScript('Stop'),
      'if not defined ORCA_PANE_KEY (echo {"decision":""}& exit /b 0)',
      'if not exist "%ORCA_ANTIGRAVITY_CORE%"',
      'antigravity Stop wrapper'
    )
    expectOrderedSubstrings(
      getAntigravityWindowsWrapperScript('PreToolUse'),
      'if not defined ORCA_PANE_KEY exit /b 0',
      'if not exist "%ORCA_ANTIGRAVITY_CORE%"',
      'antigravity PreToolUse wrapper'
    )
    expectOrderedSubstrings(
      getAntigravityWindowsWrapperScript('PostToolUse'),
      'if not defined ORCA_PANE_KEY (echo {}& exit /b 0)',
      'if not exist "%ORCA_ANTIGRAVITY_CORE%"',
      'antigravity PostToolUse wrapper'
    )
    expectOrderedSubstrings(
      getCursorWindowsPromptWrapperScript(),
      'if not defined ORCA_PANE_KEY (echo {"continue":true}& exit /b 0)',
      'if not exist "%ORCA_CURSOR_HOOK_CORE%"',
      'cursor beforeSubmitPrompt wrapper'
    )
    expectOrderedSubstrings(
      getManagedStatusLineScript('local'),
      'if not defined ORCA_PANE_KEY exit /b 0',
      'if not "%CLAUDE_JOB_DIR%"=="" exit /b 0',
      'claude statusline windows early exit'
    )
  })

  it('guards buildPosixHookPayloadCapture by default while keeping Codex POSIX and Windows entry bytes unchanged', () => {
    const expectedExecCatLine =
      'payload=$(if [ -x /bin/cat ]; then exec /bin/cat 2>/dev/null; fi; { command -p cat 2>/dev/null || cat; })'
    const defaultCapture = buildPosixHookPayloadCapture('exit', POSIX_HOOK_STDIN_EXEC)
    expect(defaultCapture[0]).toBe('[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ] || exit 0')
    expect(defaultCapture[1]).toBe(expectedExecCatLine)

    const codexPosix = getCodexScript('posix')
    expect(codexPosix.startsWith(`#!/bin/sh\n${expectedExecCatLine}\n`)).toBe(true)
    expect(codexPosix).not.toContain('[ -n "${ORCA_PANE_KEY-}${ORCA_AGENT_PANE-}" ] || exit 0')

    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const codexWin = getCodexScript('local')
    expectOrderedSubstrings(
      codexWin,
      'if not "%CODEX_THREAD_ID%"=="" exit /b 0',
      '"%~dp0post\\orca-agent-hook.exe" post codex 6000 codexHome=CODEX_HOME >nul 2>nul',
      'codex windows nested codex guard before helper'
    )
    expectOrderedSubstrings(
      codexWin,
      'if not defined ORCA_PANE_KEY exit /b 0',
      'if not "%CODEX_THREAD_ID%"=="" exit /b 0',
      'codex windows pane guard before nested codex guard'
    )
    expectOrderedSubstrings(
      codexWin,
      '"%~dp0post\\orca-agent-hook.exe" post codex 6000 codexHome=CODEX_HOME >nul 2>nul',
      'if defined ORCA_AGENT_HOOK_ENDPOINT if exist "%ORCA_AGENT_HOOK_ENDPOINT%" call "%%ORCA_AGENT_HOOK_ENDPOINT%%" 2>nul',
      'codex windows helper before endpoint load'
    )
  })

  it('loads Command Code endpoint once before recovery and keeps fallback coordinate guards without clearing curl config', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const script = buildCommandCodeManagedScript('local')
    const clearCurlConfig = 'set "ORCA_AGENT_HOOK_CURL_CONFIG="'
    expect(script.split(clearCurlConfig)).toHaveLength(2)
    expectOrderedSubstrings(
      script,
      clearCurlConfig,
      'call :sourceEndpointByPort',
      'command-code endpoint load before recovery'
    )
    expectOrderedSubstrings(
      script,
      'call :sourceEndpointByPort',
      '"%~dp0post\\orca-agent-hook.exe" post command-code 6000 >nul 2>nul',
      'command-code recovery before helper'
    )
    expectOrderedSubstrings(
      script,
      '"%~dp0post\\orca-agent-hook.exe" post command-code 6000 >nul 2>nul',
      'if "%ORCA_AGENT_HOOK_TOKEN%"=="" exit /b 0',
      'command-code helper before fallback token guard'
    )
    expectOrderedSubstrings(
      script,
      'if "%ORCA_AGENT_HOOK_PORT%"=="" exit /b 0',
      'curl.exe',
      'command-code fallback port guard before curl'
    )
  })
})
