import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runProcess, runProcessSync } from '@orca/process-host'
import {
  buildCodexHookCommand,
  CODEX_HOOK_COMMAND_FORM,
  codexHookCommandCarriesStatusMessage,
  readCodexHookCommandForm
} from './codex-hook-command-form'
import {
  buildCodexManagedHook,
  CODEX_EVENTS,
  computeOrcaCodexHookHashes,
  getCodexManagedHookInstallMaterial,
  wrapReadablePosixHookCommand
} from './codex-hook-definition'
import { getManagedScript } from './codex-hook-script'
import { buildCodexRemoteHookCommand } from '../installation/codex-hook-remote-install'
import { buildWindowsHookEnvironmentGuardLines } from '../../../agent-hooks/installation/scripts/hook-stdin-contract'

const EXPECTED_POSIX_FORM_3 =
  ': orca-agent-hook-form=3; [ -n "${ORCA_PANE_KEY-}" ] || exit 0; if [ -n "${ORCA_AGENT_HOOK_ROOT-}" ] && [ -f "${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" ]; then /bin/sh "${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" || :; elif [ -z "${ORCA_AGENT_HOOK_ROOT-}" ] && [ -n "${ORCA_AGENT_HOOK_PORT-}" ] && [ -f "${HOME-}/.orca/agent-hooks/codex-hook.sh" ]; then /bin/sh "${HOME-}/.orca/agent-hooks/codex-hook.sh" || :; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi'

const TMP_DIR_PREFIX = 'orca-codex-hook-form-'

function getRealHomePaths(): Set<string> {
  const homes = new Set<string>([realpathSync(homedir())])
  for (const key of ['HOME', 'USERPROFILE'] as const) {
    const val = process.env[key]
    if (val && existsSync(val)) {
      homes.add(realpathSync(val))
    }
  }
  return homes
}

function assertSafeTempDir(targetPath: string, label: string): string {
  const resolved = realpathSync(targetPath)
  if (getRealHomePaths().has(resolved)) {
    throw new Error(`Refusing to touch real home directory via ${label}`)
  }
  const tmpRoot = realpathSync(tmpdir())
  const expectedPrefix = `${tmpRoot}${tmpRoot.endsWith(sep) ? '' : sep}${TMP_DIR_PREFIX}`
  if (!resolved.startsWith(expectedPrefix)) {
    throw new Error(`Refusing to use non-temp path via ${label}: ${resolved}`)
  }
  return resolved
}

function buildIsolatedEnv(
  privateHome: string,
  overrides: Record<string, string | undefined> = {}
): Record<string, string> {
  const realHomes = getRealHomePaths()
  const resolvedPrivate = assertSafeTempDir(privateHome, 'privateHome')
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith('ORCA_') && key !== 'TMUX' && key !== 'TMUX_PANE') {
      env[key] = value
    }
  }
  env.HOME = resolvedPrivate
  env.USERPROFILE = resolvedPrivate
  env.CODEX_HOME = join(resolvedPrivate, '.codex')
  env.CLAUDE_CONFIG_DIR = join(resolvedPrivate, '.claude')
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key]
    } else {
      env[key] = value
    }
  }
  for (const key of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR'] as const) {
    const val = env[key]
    if (val && existsSync(val) && realHomes.has(realpathSync(val))) {
      throw new Error(`Refusing to run hook test with ${key} resolving to real home`)
    }
  }
  return env
}

function runShWithHeldOpenStdin(
  command: string,
  env: Record<string, string>
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], {
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`Timed out waiting for held-open stdin exit: ${command}`))
    }, 3000)
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      child.stdin.destroy()
      resolve({ code, stdout, stderr })
    })
  })
}

describe('Codex hook command form 3, wrappers, and scripts', () => {
  it('freezes form 3 POSIX bytes, key-only SSH/WSL wrappers, Windows command bytes, statusMessage, and hashes', () => {
    expect(CODEX_HOOK_COMMAND_FORM).toBe(3)

    const posixCmd = buildCodexHookCommand('/Users/dev/.orca/agent-hooks/codex-hook.sh', 'darwin')
    expect(posixCmd).toBe(EXPECTED_POSIX_FORM_3)
    expect(readCodexHookCommandForm(posixCmd, posixCmd)).toBe(3)
    expect(readCodexHookCommandForm(': orca-agent-hook-form=2; if ...; fi', posixCmd)).toBe(2)
    expect(readCodexHookCommandForm(': orca-agent-hook-form=4; if ...; fi', posixCmd)).toBe(4)

    const winBare = buildCodexHookCommand(
      'C:\\Users\\dev\\.orca\\agent-hooks\\codex-hook.cmd',
      'win32'
    )
    expect(winBare).toBe('C:/Users/dev/.orca/agent-hooks/codex-hook.cmd')

    const winComplex = buildCodexHookCommand(
      'C:\\Users\\Jane & Doe\\.orca\\agent-hooks\\codex-hook.cmd',
      'win32',
      { SystemRoot: 'C:\\Windows' }
    )
    expect(winComplex).toBe(
      'C:\\Windows\\System32\\cmd.exe --% /d /v:off /c @"C:/Users/Jane & Doe/.orca/agent-hooks/codex-hook.cmd"'
    )

    expect(codexHookCommandCarriesStatusMessage(': orca-agent-hook-form=1; if ...; fi')).toBe(false)
    expect(codexHookCommandCarriesStatusMessage(': orca-agent-hook-form=2; if ...; fi')).toBe(true)
    expect(codexHookCommandCarriesStatusMessage(posixCmd)).toBe(true)
    expect(codexHookCommandCarriesStatusMessage(': orca-agent-hook-form=4; if ...; fi')).toBe(true)
    expect(codexHookCommandCarriesStatusMessage(winBare)).toBe(false)
    expect(codexHookCommandCarriesStatusMessage(winComplex)).toBe(false)

    const quotedPath = "/home/dev/o'brien/.orca/agent-hooks/codex-hook.sh"
    const readable = wrapReadablePosixHookCommand(quotedPath)
    expect(readable).toBe(
      `[ -n "\${ORCA_PANE_KEY-}" ] || exit 0; if [ -f '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh' ] && [ -r '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh' ]; then /bin/sh '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh'; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi`
    )
    expect(buildCodexRemoteHookCommand(quotedPath, true)).toBe(readable)

    const sshOrdinary = buildCodexRemoteHookCommand(quotedPath, false)
    expect(sshOrdinary).toBe(
      `[ -n "\${ORCA_PANE_KEY-}" ] || exit 0; if [ -f '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh' ] && [ -r '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh' ] && [ -x '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh' ]; then /bin/sh '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh'; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi`
    )
    expect(codexHookCommandCarriesStatusMessage(readable)).toBe(false)
    expect(codexHookCommandCarriesStatusMessage(sshOrdinary)).toBe(false)

    // Real and managed homes share the exact same command and statusMessage, so their hashes match.
    const material = getCodexManagedHookInstallMaterial()
    expect(computeOrcaCodexHookHashes(material.command)).toEqual(computeOrcaCodexHookHashes())
    for (const eventName of CODEX_EVENTS) {
      const hook = buildCodexManagedHook(posixCmd, eventName)
      expect(hook.statusMessage).toBe('Reporting status to Orca')
    }
  })

  it('guards Windows codex-hook.cmd once before endpoint load while preserving port/token checks and other callers', () => {
    const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const winLines = getManagedScript('local').split('\r\n')
      const earlyPaneIdx = winLines.indexOf('if not defined ORCA_PANE_KEY exit /b 0')
      const endpointIdx = winLines.findIndex((line) => line.includes('ORCA_AGENT_HOOK_ENDPOINT'))
      const portGuardIdx = winLines.indexOf('if "%ORCA_AGENT_HOOK_PORT%"=="" exit /b 0')
      const tokenGuardIdx = winLines.indexOf('if "%ORCA_AGENT_HOOK_TOKEN%"=="" exit /b 0')
      const paneGuardLines = winLines.filter(
        (line) => line.includes('ORCA_PANE_KEY') && line.includes('exit /b 0')
      )

      expect(winLines[0]).toBe('@echo off')
      expect(earlyPaneIdx).toBe(1)
      expect(earlyPaneIdx).toBeLessThan(endpointIdx)
      expect(paneGuardLines).toEqual(['if not defined ORCA_PANE_KEY exit /b 0'])
      expect(portGuardIdx).toBeGreaterThan(endpointIdx)
      expect(tokenGuardIdx).toBeGreaterThan(endpointIdx)
    } finally {
      if (hostPlatform) {
        Object.defineProperty(process, 'platform', hostPlatform)
      }
    }

    // Other callers using the full environment guard still keep all three checks.
    expect(buildWindowsHookEnvironmentGuardLines()).toEqual([
      'if "%ORCA_AGENT_HOOK_PORT%"=="" exit /b 0',
      'if "%ORCA_AGENT_HOOK_TOKEN%"=="" exit /b 0',
      'if "%ORCA_PANE_KEY%"=="" exit /b 0'
    ])
  })

  describe.skipIf(process.platform === 'win32')('POSIX execution outside and inside Orca', () => {
    let tmpDir: string
    let server: Server
    let port: number
    let requests: { token: string | string[] | undefined; body: string }[]

    beforeEach(async () => {
      tmpDir = mkdtempSync(join(tmpdir(), TMP_DIR_PREFIX))
      requests = []
      server = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          requests.push({
            token: req.headers['x-orca-agent-hook-token'],
            body: Buffer.concat(chunks).toString('utf8')
          })
          res.writeHead(204).end()
        })
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Expected loopback server address')
      }
      port = address.port
    })

    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      if (tmpDir && existsSync(tmpDir)) {
        const safeTmp = assertSafeTempDir(tmpDir, 'tmpDir')
        rmSync(safeTmp, { recursive: true, force: true })
      }
    })

    it('exits immediately outside Orca (including alias-only on present and missing targets) and preserves in-pane execution across form 3, readable WSL/SSH, and ordinary SSH', async () => {
      const rootDir = join(tmpDir, 'hook-root')
      const rootScriptDir = join(rootDir, 'agent-hooks')
      const sharedScriptDir = join(tmpDir, '.orca', 'agent-hooks')
      mkdirSync(rootScriptDir, { recursive: true })
      mkdirSync(sharedScriptDir, { recursive: true })
      const markerFile = join(tmpDir, 'invoked.marker')
      const outsideScriptBody = `#!/bin/sh\nprintf 'ran' > "${markerFile}"\nexit 9\n`
      const rootScript = join(rootScriptDir, 'codex-hook.sh')
      const sharedScript = join(sharedScriptDir, 'codex-hook.sh')
      const missingScript = join(tmpDir, 'absent', 'codex-hook.sh')
      writeFileSync(rootScript, outsideScriptBody, { mode: 0o755 })
      writeFileSync(sharedScript, outsideScriptBody, { mode: 0o755 })

      const form3 = buildCodexHookCommand(sharedScript, 'linux')
      const presentCommands = [
        form3,
        wrapReadablePosixHookCommand(sharedScript),
        buildCodexRemoteHookCommand(sharedScript, false)
      ]
      const missingCommands = [
        form3,
        wrapReadablePosixHookCommand(missingScript),
        buildCodexRemoteHookCommand(missingScript, false)
      ]

      const outsideCases: Record<string, string | undefined>[] = [
        { ORCA_AGENT_HOOK_ROOT: rootDir, ORCA_AGENT_HOOK_PORT: String(port) },
        { ORCA_PANE_KEY: '', ORCA_AGENT_HOOK_ROOT: rootDir, ORCA_AGENT_HOOK_PORT: String(port) },
        {
          ORCA_AGENT_PANE: 'tab-1:leaf-1',
          ORCA_AGENT_HOOK_ROOT: rootDir,
          ORCA_AGENT_HOOK_PORT: String(port)
        }
      ]

      // Present targets must exit immediately without reading stdin or executing the target script.
      for (const command of presentCommands) {
        for (const overrides of outsideCases) {
          const result = await runShWithHeldOpenStdin(command, buildIsolatedEnv(tmpDir, overrides))
          expect(result).toEqual({ code: 0, stdout: '', stderr: '' })
        }
      }
      // Missing targets must also exit immediately without waiting on held-open stdin (including alias-only).
      for (const command of missingCommands) {
        for (const overrides of [
          { ORCA_AGENT_HOOK_ROOT: join(tmpDir, 'absent-root') },
          {
            ORCA_AGENT_PANE: 'tab-1:leaf-1',
            ORCA_AGENT_HOOK_ROOT: join(tmpDir, 'absent-root')
          }
        ]) {
          const result = await runShWithHeldOpenStdin(command, buildIsolatedEnv(tmpDir, overrides))
          expect(result).toEqual({ code: 0, stdout: '', stderr: '' })
        }
      }
      expect(existsSync(markerFile)).toBe(false)

      // Paired inside-Orca controls prove root, shared, readable-only, executable SSH, and drain paths still work.
      const nonExecScript = join(tmpDir, 'readable-only.sh')
      writeFileSync(rootScript, '#!/bin/sh\ncat >/dev/null\nprintf root\n', { mode: 0o644 })
      writeFileSync(sharedScript, '#!/bin/sh\ncat >/dev/null\nprintf shared\n', { mode: 0o755 })
      writeFileSync(nonExecScript, '#!/bin/sh\ncat >/dev/null\nprintf readable\n', { mode: 0o444 })
      chmodSync(nonExecScript, 0o444)

      const rootRun = runProcessSync({
        program: '/bin/sh',
        args: ['-c', form3],
        input: '{"hook_event_name":"Stop"}',
        env: buildIsolatedEnv(tmpDir, {
          ORCA_PANE_KEY: 'tab-1:leaf-1',
          ORCA_AGENT_HOOK_ROOT: rootDir,
          ORCA_AGENT_HOOK_PORT: String(port)
        }),
        timeoutMs: 5000
      })
      expect(rootRun).toMatchObject({ code: 0, stdout: 'root', stderr: '' })

      const sharedRun = runProcessSync({
        program: '/bin/sh',
        args: ['-c', form3],
        input: '{"hook_event_name":"Stop"}',
        env: buildIsolatedEnv(tmpDir, {
          ORCA_PANE_KEY: 'tab-1:leaf-1',
          ORCA_AGENT_HOOK_PORT: String(port)
        }),
        timeoutMs: 5000
      })
      expect(sharedRun).toMatchObject({ code: 0, stdout: 'shared', stderr: '' })

      const missingDrainRun = runProcessSync({
        program: '/bin/sh',
        args: ['-c', form3],
        input: 'x'.repeat(200_000),
        env: buildIsolatedEnv(tmpDir, {
          ORCA_PANE_KEY: 'tab-1:leaf-1',
          ORCA_AGENT_HOOK_ROOT: join(tmpDir, 'absent-root')
        }),
        timeoutMs: 5000
      })
      expect(missingDrainRun).toMatchObject({ code: 0, stdout: '', stderr: '' })

      const readableRun = runProcessSync({
        program: '/bin/sh',
        args: ['-c', wrapReadablePosixHookCommand(nonExecScript)],
        input: '{"hook_event_name":"Stop"}',
        env: buildIsolatedEnv(tmpDir, { ORCA_PANE_KEY: 'tab-1:leaf-1' }),
        timeoutMs: 5000
      })
      expect(readableRun).toMatchObject({ code: 0, stdout: 'readable', stderr: '' })

      const sshExecRun = runProcessSync({
        program: '/bin/sh',
        args: ['-c', buildCodexRemoteHookCommand(sharedScript, false)],
        input: '{"hook_event_name":"Stop"}',
        env: buildIsolatedEnv(tmpDir, { ORCA_PANE_KEY: 'tab-1:leaf-1' }),
        timeoutMs: 5000
      })
      expect(sshExecRun).toMatchObject({ code: 0, stdout: 'shared', stderr: '' })

      // Ordinary SSH keeps its executable check: a readable-only target drains instead of executing.
      const sshNonExecRun = runProcessSync({
        program: '/bin/sh',
        args: ['-c', buildCodexRemoteHookCommand(nonExecScript, false)],
        input: 'x'.repeat(200_000),
        env: buildIsolatedEnv(tmpDir, { ORCA_PANE_KEY: 'tab-1:leaf-1' }),
        timeoutMs: 5000
      })
      expect(sshNonExecRun).toMatchObject({ code: 0, stdout: '', stderr: '' })
    })

    it('guards codex-hook.sh directly before stdin or endpoint reads outside Orca, and delivers with rotated endpoint inside Orca', async () => {
      const scriptPath = join(tmpDir, 'codex-hook.sh')
      writeFileSync(scriptPath, getManagedScript('posix'), { mode: 0o755 })
      const endpointMarker = join(tmpDir, 'endpoint-read.marker')
      const endpointPath = join(tmpDir, 'endpoint.env')
      writeFileSync(
        endpointPath,
        [
          `printf 'sourced' > "${endpointMarker}"`,
          `ORCA_AGENT_HOOK_PORT=${port}`,
          'ORCA_AGENT_HOOK_TOKEN=rotated-token'
        ].join('\n'),
        'utf-8'
      )

      for (const overrides of [
        {
          ORCA_AGENT_HOOK_ENDPOINT: endpointPath,
          ORCA_AGENT_HOOK_PORT: String(port),
          ORCA_AGENT_HOOK_TOKEN: 'stale-token'
        },
        {
          ORCA_AGENT_PANE: 'tab-1:leaf-1',
          ORCA_AGENT_HOOK_ENDPOINT: endpointPath,
          ORCA_AGENT_HOOK_PORT: String(port),
          ORCA_AGENT_HOOK_TOKEN: 'stale-token'
        }
      ]) {
        const outside = await runShWithHeldOpenStdin(
          `/bin/sh '${scriptPath}'`,
          buildIsolatedEnv(tmpDir, overrides)
        )
        expect(outside).toEqual({ code: 0, stdout: '', stderr: '' })
      }
      expect(existsSync(endpointMarker)).toBe(false)
      expect(requests).toHaveLength(0)

      const inside = await runProcess({
        program: '/bin/sh',
        args: [scriptPath],
        input: '{"hook_event_name":"Stop"}',
        env: buildIsolatedEnv(tmpDir, {
          ORCA_PANE_KEY: 'tab-1:leaf-1',
          ORCA_AGENT_HOOK_ENDPOINT: endpointPath,
          ORCA_AGENT_HOOK_PORT: '1',
          ORCA_AGENT_HOOK_TOKEN: 'stale-token'
        }),
        timeoutMs: 5000
      })
      expect(inside).toMatchObject({ code: 0, stdout: '', stderr: '' })
      expect(existsSync(endpointMarker)).toBe(true)
      expect(requests).toHaveLength(1)
      expect(requests[0]?.token).toBe('rotated-token')
      expect(requests[0]?.body).toContain('Stop')
    })
  })
})
