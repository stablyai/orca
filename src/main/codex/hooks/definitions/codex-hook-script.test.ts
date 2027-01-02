import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getManagedScript } from './codex-hook-script'

const HOOK_TOKEN = 'codex-test-token-1234'
const PANE_KEY = 'tab-codex:pane-1'

type RunResult = {
  code: number | null
  stdout: string
  stderr: string
}

function runPosixScript(
  scriptPath: string,
  payload: string,
  env: NodeJS.ProcessEnv
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', [scriptPath], { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
    child.stdin.end(payload)
  })
}

describe.skipIf(process.platform === 'win32')(
  'Codex POSIX hook script PreToolUse forwarding',
  () => {
    let workDir: string
    let scriptPath: string
    let server: Server
    let port: number
    let received: { url: string; headers: IncomingHttpHeaders; body: string }[]
    let nextResponse: { status: number; body?: string; contentType?: string }

    beforeEach(async () => {
      workDir = mkdtempSync(join(tmpdir(), 'orca-codex-hook-decision-'))
      scriptPath = join(workDir, 'codex-hook.sh')
      writeFileSync(scriptPath, getManagedScript('posix'), { mode: 0o700 })
      received = []
      nextResponse = { status: 204 }
      server = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          received.push({
            url: req.url ?? '',
            headers: req.headers,
            body: Buffer.concat(chunks).toString('utf8')
          })
          if (nextResponse.body !== undefined) {
            res.writeHead(nextResponse.status, {
              'content-type': nextResponse.contentType ?? 'application/json'
            })
            res.end(nextResponse.body)
            return
          }
          res.writeHead(nextResponse.status).end()
        })
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Expected loopback port')
      }
      port = address.port
    })

    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(workDir, { recursive: true, force: true })
    })

    function baseEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
      return {
        PATH: '/usr/bin:/bin',
        HOME: workDir,
        TMPDIR: workDir,
        ORCA_PANE_KEY: PANE_KEY,
        ORCA_TAB_ID: 'tab-codex',
        ORCA_WORKTREE_ID: 'wt-1',
        ORCA_AGENT_HOOK_PORT: String(port),
        ORCA_AGENT_HOOK_TOKEN: HOOK_TOKEN,
        ORCA_AGENT_HOOK_ENV: 'production',
        ORCA_AGENT_HOOK_VERSION: '1',
        ORCA_AGENT_HOOK_TRANSPORT: 'raw-json-v1',
        ...overrides
      }
    }

    it('passes /bin/sh -n syntax check', () => {
      const check = spawnSync('/bin/sh', ['-n', scriptPath], { encoding: 'utf8' })
      expect(check.status, check.stderr).toBe(0)
    })

    it('prints a valid Codex PreToolUse rewrite JSON verbatim across raw-json and form transports', async () => {
      const rewriteJson = JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: { command: `rtk git status --format='$USER \`id\` "quoted" \\n'` }
        }
      })
      nextResponse = { status: 200, body: rewriteJson }

      for (const [transport, payload] of [
        [
          'raw-json-v1',
          '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git status"}}'
        ],
        [
          'form',
          '{"hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {"command": "git status"}}'
        ]
      ] as const) {
        const result = await runPosixScript(
          scriptPath,
          payload,
          baseEnv({ ORCA_AGENT_HOOK_TRANSPORT: transport })
        )
        expect(result).toEqual({ code: 0, stdout: `${rewriteJson}\n`, stderr: '' })
        expect(received.at(-1)?.headers['x-orca-hook-decision']).toBe('codex-pre-tool-use-v1')
      }
    })

    it('fails open with empty stdout on 204, non-decision replies, HTTP errors, unreachable server, and curl timeouts', async () => {
      const preToolPayload =
        '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git status"}}'

      // 204 No Content
      nextResponse = { status: 204 }
      expect(await runPosixScript(scriptPath, preToolPayload, baseEnv())).toEqual({
        code: 0,
        stdout: '',
        stderr: ''
      })

      // Non-decision or malformed 200 bodies must never be printed.
      for (const body of [
        '{}',
        '{"ok":true}',
        '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}',
        '{"hookSpecificOutput":{"hookEventName":"PreToolUse","updatedInput":{"command":"rtk git status"}}}',
        '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{"command":"rtk git status"}}}\n{"extra":true}',
        '<html>error</html>'
      ]) {
        nextResponse = { status: 200, body }
        expect(await runPosixScript(scriptPath, preToolPayload, baseEnv()), body).toEqual({
          code: 0,
          stdout: '',
          stderr: ''
        })
      }

      // 500 server error
      nextResponse = { status: 500, body: 'Internal Server Error', contentType: 'text/plain' }
      expect(await runPosixScript(scriptPath, preToolPayload, baseEnv())).toEqual({
        code: 0,
        stdout: '',
        stderr: ''
      })

      // Unreachable Orca server
      await new Promise<void>((resolve) => server.close(() => resolve()))
      expect(await runPosixScript(scriptPath, preToolPayload, baseEnv())).toEqual({
        code: 0,
        stdout: '',
        stderr: ''
      })

      // Timeout (curl exit 28 with partial stdout) must discard partial body and exit 0 cleanly.
      const fakeBin = join(workDir, 'timeout-bin')
      mkdirSync(fakeBin, { recursive: true })
      writeFileSync(
        join(fakeBin, 'curl'),
        [
          '#!/bin/sh',
          'printf \'{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","updatedInput":{"command":"partial"}}\'',
          'exit 28'
        ].join('\n'),
        { mode: 0o755 }
      )
      expect(
        await runPosixScript(
          scriptPath,
          preToolPayload,
          baseEnv({ PATH: `${fakeBin}:/usr/bin:/bin` })
        )
      ).toEqual({ code: 0, stdout: '', stderr: '' })
    })

    it('keeps non-PreToolUse events fire-and-forget without decision header or stdout output', async () => {
      const rewriteJson = JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: { command: 'rtk git status' }
        }
      })
      nextResponse = { status: 200, body: rewriteJson }

      for (const payload of [
        '{"hook_event_name":"PostToolUse","tool_name":"Bash","tool_input":{"command":"git status"}}',
        '{"hook_event_name":"Stop","last_assistant_message":"done"}'
      ]) {
        const result = await runPosixScript(scriptPath, payload, baseEnv())
        expect(result).toEqual({ code: 0, stdout: '', stderr: '' })
        expect(received.at(-1)?.headers['x-orca-hook-decision']).toBeUndefined()
      }
    })

    it('preserves rewrite forwarding over WSL curl.exe fallback and shares one 8 s wait budget', async () => {
      const fakeBin = join(workDir, 'wsl-bin')
      mkdirSync(fakeBin, { recursive: true })
      const winCurlLog = join(workDir, 'win-curl.log')
      const tickFile = join(workDir, 'epoch.txt')
      const rewriteJson = JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: { command: 'rtk git status' }
        }
      })

      // Simulated Linux curl always fails with connection refused.
      writeFileSync(join(fakeBin, 'curl'), '#!/bin/sh\nexit 7\n', { mode: 0o755 })
      writeFileSync(join(fakeBin, 'wslpath'), '#!/bin/sh\nprintf "%s\\n" "$2"\n', { mode: 0o755 })
      // Deterministic date stub: advances epoch by ORCA_TEST_ELAPSED on second call.
      writeFileSync(
        join(fakeBin, 'date'),
        [
          '#!/bin/sh',
          `if [ ! -f "${tickFile}" ]; then`,
          `  printf "1000\\n" > "${tickFile}"`,
          '  printf "1000\\n"',
          'else',
          '  printf "%s\\n" "$((1000 + ${ORCA_TEST_ELAPSED:-0}))"',
          'fi'
        ].join('\n'),
        { mode: 0o755 }
      )
      writeFileSync(
        join(fakeBin, 'curl.exe'),
        [
          '#!/bin/sh',
          `printf "%s\\n" "$*" > "${winCurlLog}"`,
          `printf '%s' '${rewriteJson}'`,
          'exit 0'
        ].join('\n'),
        { mode: 0o755 }
      )

      const preToolPayload =
        '{"hook_event_name":"PreToolUse","tool_name":"Bash","tool_input":{"command":"git status"}}'

      // Case 1: Linux curl fails after 2 s; curl.exe gets the remaining 6 s budget and prints the rewrite.
      const fallbackResult = await runPosixScript(
        scriptPath,
        preToolPayload,
        baseEnv({
          PATH: `${fakeBin}:/usr/bin:/bin`,
          WSL_DISTRO_NAME: 'Ubuntu',
          ORCA_TEST_ELAPSED: '2'
        })
      )
      expect(fallbackResult).toEqual({ code: 0, stdout: `${rewriteJson}\n`, stderr: '' })
      const winCurlArgs = readFileSync(winCurlLog, 'utf8')
      expect(winCurlArgs).toContain('--max-time 6')
      expect(winCurlArgs).toContain('X-Orca-Hook-Decision: codex-pre-tool-use-v1')

      // Case 2: Linux curl exhausted the full 8 s budget; curl.exe is skipped and original input proceeds.
      rmSync(tickFile, { force: true })
      rmSync(winCurlLog, { force: true })
      const exhaustedResult = await runPosixScript(
        scriptPath,
        preToolPayload,
        baseEnv({
          PATH: `${fakeBin}:/usr/bin:/bin`,
          WSL_DISTRO_NAME: 'Ubuntu',
          ORCA_TEST_ELAPSED: '8'
        })
      )
      expect(exhaustedResult).toEqual({ code: 0, stdout: '', stderr: '' })
      expect(() => readFileSync(winCurlLog, 'utf8')).toThrow()

      // Case 3: Clock read fails on start or end; curl.exe is skipped so total wait never exceeds 8 s.
      for (const dateMode of ['fail-start', 'fail-end'] as const) {
        rmSync(tickFile, { force: true })
        rmSync(winCurlLog, { force: true })
        writeFileSync(
          join(fakeBin, 'date'),
          dateMode === 'fail-start'
            ? '#!/bin/sh\nexit 1\n'
            : [
                '#!/bin/sh',
                `if [ ! -f "${tickFile}" ]; then`,
                `  printf "1000\\n" > "${tickFile}"`,
                '  printf "1000\\n"',
                'else',
                '  exit 1',
                'fi'
              ].join('\n'),
          { mode: 0o755 }
        )
        const clockFailResult = await runPosixScript(
          scriptPath,
          preToolPayload,
          baseEnv({
            PATH: `${fakeBin}:/usr/bin:/bin`,
            WSL_DISTRO_NAME: 'Ubuntu'
          })
        )
        expect(clockFailResult, dateMode).toEqual({ code: 0, stdout: '', stderr: '' })
        expect(() => readFileSync(winCurlLog, 'utf8'), dateMode).toThrow()
      }
    })
  }
)
