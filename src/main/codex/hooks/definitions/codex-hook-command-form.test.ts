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
import { join } from 'node:path'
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
import { wrapPosixHookCommand } from '../../../agent-hooks/installation/commands/posix-hook-command'

const EXPECTED_POSIX_FORM_3 =
  ': orca-agent-hook-form=3; [ -n "${ORCA_PANE_KEY-}" ] || exit 0; if [ -n "${ORCA_AGENT_HOOK_ROOT-}" ] && [ -f "${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" ]; then /bin/sh "${ORCA_AGENT_HOOK_ROOT-}/agent-hooks/codex-hook.sh" || :; elif [ -z "${ORCA_AGENT_HOOK_ROOT-}" ] && [ -n "${ORCA_AGENT_HOOK_PORT-}" ] && [ -f "${HOME-}/.orca/agent-hooks/codex-hook.sh" ]; then /bin/sh "${HOME-}/.orca/agent-hooks/codex-hook.sh" || :; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi'

function assertNotRealHome(targetPath: string, label: string): string {
  const realHome = realpathSync(homedir())
  const resolved = realpathSync(targetPath)
  if (resolved === realHome) {
    throw new Error(`Refusing to touch real home directory via ${label}`)
  }
  return resolved
}

function buildIsolatedEnv(
  privateHome: string,
  overrides: Record<string, string | undefined> = {}
): Record<string, string> {
  const realHome = realpathSync(homedir())
  const resolvedPrivate = assertNotRealHome(privateHome, 'privateHome')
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
    if (val && existsSync(val) && realpathSync(val) === realHome) {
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
  it('freezes form 3 POSIX bytes, keeps Windows command bytes stable, and preserves statusMessage and hashes', () => {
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

    const readable = wrapReadablePosixHookCommand(
      "/home/dev/o'brien/.orca/agent-hooks/codex-hook.sh"
    )
    expect(readable).toBe(
      `[ -n "\${ORCA_PANE_KEY-}" ] || exit 0; if [ -f '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh' ] && [ -r '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh' ]; then /bin/sh '/home/dev/o'\\''brien/.orca/agent-hooks/codex-hook.sh'; else { command -p cat 2>/dev/null || cat; } >/dev/null 2>&1 || :; fi`
    )
    expect(codexHookCommandCarriesStatusMessage(readable)).toBe(false)

    // Real and managed homes share the exact same command and statusMessage, so their hashes match.
    const material = getCodexManagedHookInstallMaterial()
    expect(computeOrcaCodexHookHashes(material.command)).toEqual(computeOrcaCodexHookHashes())
    for (const eventName of CODEX_EVENTS) {
      const hook = buildCodexManagedHook(posixCmd, eventName)
      expect(hook.statusMessage).toBe('Reporting status to Orca')
    }
  })

  it('places the pane guard as the first instruction in both Windows .cmd and POSIX .sh scripts', () => {
    const posixLines = getManagedScript('posix').split('\n')
    expect(posixLines[0]).toBe('#!/bin/sh')
    expect(posixLines[1]).toBe('[ -n "${ORCA_PANE_KEY-}" ] || exit 0')
    expect(posixLines.indexOf('[ -n "${ORCA_PANE_KEY-}" ] || exit 0')).toBeLessThan(
      posixLines.findIndex((line) => line.startsWith('payload=$('))
    )

    const hostPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      const winLines = getManagedScript('local').split('\r\n')
      expect(winLines[0]).toBe('@echo off')
      expect(winLines[1]).toBe('if not defined ORCA_PANE_KEY exit /b 0')
      expect(winLines[2]).toBe('setlocal DisableDelayedExpansion')
      expect(winLines.indexOf('if not defined ORCA_PANE_KEY exit /b 0')).toBeLessThan(
        winLines.findIndex((line) => line.includes('ORCA_AGENT_HOOK_ENDPOINT'))
      )
    } finally {
      if (hostPlatform) {
        Object.defineProperty(process, 'platform', hostPlatform)
      }
    }
  })

  describe.skipIf(process.platform === 'win32')('POSIX execution outside and inside Orca', () => {
    let tmpDir: string
    let server: Server
    let port: number
    let requests: { token: string | string[] | undefined; body: string }[]

    beforeEach(async () => {
      tmpDir = mkdtempSync(join(tmpdir(), 'orca-codex-hook-form-'))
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
        const safeTmp = assertNotRealHome(tmpDir, 'tmpDir')
        rmSync(safeTmp, { recursive: true, force: true })
      }
    })

    it('exits immediately without reading stdin or invoking scripts outside Orca across form 3, WSL/SSH readable, and SSH ordinary commands', async () => {
      const rootDir = join(tmpDir, 'hook-root')
      const rootScriptDir = join(rootDir, 'agent-hooks')
      const sharedScriptDir = join(tmpDir, '.orca', 'agent-hooks')
      mkdirSync(rootScriptDir, { recursive: true })
      mkdirSync(sharedScriptDir, { recursive: true })
      const markerFile = join(tmpDir, 'invoked.marker')
      const scriptBody = `#!/bin/sh\nprintf 'ran' > "${markerFile}"\nexit 9\n`
      const rootScript = join(rootScriptDir, 'codex-hook.sh')
      const sharedScript = join(sharedScriptDir, 'codex-hook.sh')
      writeFileSync(rootScript, scriptBody, { mode: 0o755 })
      writeFileSync(sharedScript, scriptBody, { mode: 0o755 })

      const commands = [
        buildCodexHookCommand(sharedScript, 'linux'),
        wrapReadablePosixHookCommand(sharedScript),
        wrapPosixHookCommand(sharedScript)
      ]

      const outsideCases: Record<string, string | undefined>[] = [
        { ORCA_AGENT_HOOK_ROOT: rootDir, ORCA_AGENT_HOOK_PORT: String(port) },
        { ORCA_PANE_KEY: '', ORCA_AGENT_HOOK_ROOT: rootDir, ORCA_AGENT_HOOK_PORT: String(port) },
        { HOME: undefined, ORCA_AGENT_HOOK_ROOT: rootDir }
      ]

      for (const command of commands) {
        for (const overrides of outsideCases) {
          const result = await runShWithHeldOpenStdin(command, buildIsolatedEnv(tmpDir, overrides))
          expect(result).toEqual({ code: 0, stdout: '', stderr: '' })
        }
      }
      // Form 3 and readable WSL/SSH wrapper reject scrub-safe alias without ORCA_PANE_KEY.
      for (const command of commands.slice(0, 2)) {
        const result = await runShWithHeldOpenStdin(
          command,
          buildIsolatedEnv(tmpDir, {
            ORCA_AGENT_PANE: 'tab-1:leaf-1',
            ORCA_AGENT_HOOK_ROOT: rootDir,
            ORCA_AGENT_HOOK_PORT: String(port)
          })
        )
        expect(result).toEqual({ code: 0, stdout: '', stderr: '' })
      }
      expect(existsSync(markerFile)).toBe(false)
    })

    it('preserves root selection, shared fallback, in-pane missing-file drain, and readable-only WSL/SSH execution inside Orca', () => {
      const rootDir = join(tmpDir, 'hook-root')
      const rootScriptDir = join(rootDir, 'agent-hooks')
      const sharedScriptDir = join(tmpDir, '.orca', 'agent-hooks')
      mkdirSync(rootScriptDir, { recursive: true })
      mkdirSync(sharedScriptDir, { recursive: true })
      const rootScript = join(rootScriptDir, 'codex-hook.sh')
      const sharedScript = join(sharedScriptDir, 'codex-hook.sh')
      writeFileSync(rootScript, '#!/bin/sh\ncat >/dev/null\nprintf root\n', { mode: 0o644 })
      writeFileSync(sharedScript, '#!/bin/sh\ncat >/dev/null\nprintf shared\n', { mode: 0o444 })
      chmodSync(sharedScript, 0o444)

      const form3 = buildCodexHookCommand(sharedScript, 'linux')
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

      // In-pane missing script drains stdin and exits 0.
      const missingRun = runProcessSync({
        program: '/bin/sh',
        args: ['-c', form3],
        input: 'x'.repeat(200_000),
        env: buildIsolatedEnv(tmpDir, {
          ORCA_PANE_KEY: 'tab-1:leaf-1',
          ORCA_AGENT_HOOK_ROOT: join(tmpDir, 'absent-root')
        }),
        timeoutMs: 5000
      })
      expect(missingRun).toMatchObject({ code: 0, stdout: '', stderr: '' })

      // Readable-only (non-executable) script runs via /bin/sh inside Orca.
      const readableRun = runProcessSync({
        program: '/bin/sh',
        args: ['-c', wrapReadablePosixHookCommand(sharedScript)],
        input: '{"hook_event_name":"Stop"}',
        env: buildIsolatedEnv(tmpDir, { ORCA_PANE_KEY: 'tab-1:leaf-1' }),
        timeoutMs: 5000
      })
      expect(readableRun).toMatchObject({ code: 0, stdout: 'shared', stderr: '' })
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

      const outside = await runShWithHeldOpenStdin(
        `/bin/sh '${scriptPath}'`,
        buildIsolatedEnv(tmpDir, {
          ORCA_AGENT_HOOK_ENDPOINT: endpointPath,
          ORCA_AGENT_HOOK_PORT: String(port),
          ORCA_AGENT_HOOK_TOKEN: 'stale-token'
        })
      )
      expect(outside).toEqual({ code: 0, stdout: '', stderr: '' })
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
