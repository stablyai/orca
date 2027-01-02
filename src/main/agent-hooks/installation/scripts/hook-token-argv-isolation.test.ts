import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { mergeAgentHookRequestHeaders } from '#shared/agent-hook-listener/hook-envelope'
import {
  scanFileRegionsBackward,
  scanFileRegionsBackwardAsync
} from '#shared/agent-hook-listener/reverse-file-region-scan'
import {
  readFirstTranscriptRecord,
  readFirstTranscriptRecordAsync
} from '#shared/agent-hook-listener/transcript-reader'
import { isMatchingAgentHookToken } from '#shared/agent-hook-listener/transport/agent-hook-token-check'
import {
  AGENT_HOOK_CURL_CONFIG_FILE_NAME,
  writeEndpointFile
} from '#shared/agent-hook-listener/transport/endpoint-publication'
import { getManagedScript as getAntigravityScript } from '../../../antigravity/hooks/hook-script'
import { getManagedScript as getClaudeScript } from '../../../claude/hooks/hook-script'
import { HOOK_PARENT_CAPTURE } from './hook-process-capture'
import { getManagedStatusLineScript } from '../../../claude/hooks/statusline-script'
import { getManagedScript as getCodexScript } from '../../../codex/hooks/definitions/codex-hook-script'
import { buildCommandCodeManagedScript } from '../../../command-code/command-code-managed-script'
import { getManagedScript as getCopilotScript } from '../../../copilot/copilot-managed-script'
import { getManagedScript as getCursorScript } from '../../../cursor/hook-script'
import { getManagedScript as getGeminiScript } from '../../../gemini/hook-service'
import { getGrokManagedScript } from '../../../grok/grok-hook-script'
import { buildPosixAgentHookPostCommand, buildPosixFormHookPostCommand } from './hook-post-command'

const SECRET_TOKEN = 'hook-tok-a1b2c3d4-e5f6-7890-abcd'
const SECRET_LAUNCH = 'launch-tok-f0e1d2c3-b4a5-6789'
const PANE_KEY = 'tab-1:pane-argv-test'

describe('agent hook token auth and argv isolation', () => {
  it('compares hook tokens in constant time and rejects malformed values', () => {
    expect(isMatchingAgentHookToken(SECRET_TOKEN, SECRET_TOKEN)).toBe(true)
    expect(isMatchingAgentHookToken(`${SECRET_TOKEN}x`, SECRET_TOKEN)).toBe(false)
    expect(isMatchingAgentHookToken('wrong-token-same-length-1234567', SECRET_TOKEN)).toBe(false)
    expect(isMatchingAgentHookToken([SECRET_TOKEN], SECRET_TOKEN)).toBe(false)
    expect(isMatchingAgentHookToken(undefined, SECRET_TOKEN)).toBe(false)
    expect(isMatchingAgentHookToken('', '')).toBe(false)
  })

  describe.skipIf(process.platform === 'win32')('POSIX curl argv isolation and FIFO guard', () => {
    let workDir: string
    let server: Server
    let port: number
    let received: { url: string; headers: IncomingHttpHeaders; body: string }[]

    beforeEach(async () => {
      workDir = mkdtempSync(join(tmpdir(), 'orca-hook-argv-'))
      received = []
      server = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8')
          received.push({ url: req.url ?? '', headers: req.headers, body })
          if (!isMatchingAgentHookToken(req.headers['x-orca-agent-hook-token'], SECRET_TOKEN)) {
            res.writeHead(403).end()
            return
          }
          if (req.headers['x-orca-hook-decision'] === 'claude-pre-tool-use-v1') {
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(
              '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'
            )
            return
          }
          res.writeHead(204).end()
        })
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected loopback port')
      }
      port = addr.port
    })

    afterEach(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(workDir, { recursive: true, force: true })
    })

    it('keeps hook and launch tokens off curl argv across all POSIX scripts and fallbacks', async () => {
      const endpointDir = join(workDir, 'Application Support', 'orca', 'agent-hooks')
      const endpointFile = join(endpointDir, 'endpoint.env')
      expect(
        writeEndpointFile(endpointDir, endpointFile, {
          port,
          token: SECRET_TOKEN,
          env: 'production',
          version: '1',
          transport: 'raw-json-v1'
        })
      ).toBe(true)

      expect(statSync(endpointDir).mode & 0o777).toBe(0o700)
      expect(statSync(join(endpointDir, AGENT_HOOK_CURL_CONFIG_FILE_NAME)).mode & 0o777).toBe(0o600)

      const realCurl = spawnSync('which', ['curl'], { encoding: 'utf8' }).stdout.trim()
      const fakeBin = join(workDir, 'bin')
      mkdirSync(fakeBin)
      const argvLog = join(workDir, 'curl-argv.log')
      writeFileSync(
        join(fakeBin, 'curl'),
        `#!/bin/sh\nfor a in "$@"; do printf '[%s] ' "$a" >> "${argvLog}"; done\nprintf '\\n' >> "${argvLog}"\nexec "${realCurl}" "$@"\n`,
        { mode: 0o755 }
      )

      const expectedMetaB64 = Buffer.from(
        `${PANE_KEY}\x1ftab-1\x1f${SECRET_LAUNCH}\x1fwt-1\x1fproduction\x1f1`,
        'utf8'
      ).toString('base64')

      const cases: {
        name: string
        script: string
        pathname: string
        payload: string
        expectLaunch: boolean
        extraEnv?: Record<string, string>
      }[] = [
        {
          name: 'claude',
          script: getClaudeScript('posix', { source: 'claude', decidesPreToolUse: true }),
          pathname: '/hook/claude',
          payload: '{"hook_event_name":"PreToolUse","tool_name":"Bash"}',
          expectLaunch: true
        },
        {
          name: 'codex',
          script: getCodexScript('posix'),
          pathname: '/hook/codex',
          payload: '{"hook_event_name":"Stop"}',
          expectLaunch: true
        },
        {
          name: 'muse',
          script: ['#!/bin/sh', 'payload=$(cat)', ...buildPosixAgentHookPostCommand('muse')].join(
            '\n'
          ),
          pathname: '/hook/muse',
          payload: '{"event":"Stop"}',
          expectLaunch: true
        },
        {
          name: 'antigravity',
          script: getAntigravityScript('posix'),
          pathname: '/hook/antigravity',
          payload: '{"step":"1"}',
          expectLaunch: true,
          extraEnv: { ORCA_ANTIGRAVITY_EVENT: 'Stop' }
        },
        {
          name: 'cursor',
          script: getCursorScript('posix'),
          pathname: '/hook/cursor',
          payload: '{"event":"afterAgentResponse"}',
          expectLaunch: true
        },
        {
          name: 'gemini',
          script: getGeminiScript('posix'),
          pathname: '/hook/gemini',
          payload: '{"hook_event_name":"AfterAgent"}',
          expectLaunch: true
        },
        {
          name: 'copilot',
          script: getCopilotScript('posix'),
          pathname: '/hook/copilot',
          payload: '{"tool":"bash"}',
          expectLaunch: true,
          extraEnv: { ORCA_COPILOT_HOOK_EVENT: 'postToolUse' }
        },
        {
          name: 'command-code',
          script: buildCommandCodeManagedScript('posix'),
          pathname: '/hook/command-code',
          payload: '{"event":"Stop"}',
          expectLaunch: true
        },
        {
          name: 'grok',
          script: getGrokManagedScript('posix'),
          pathname: '/hook/grok',
          payload: '{"event":"Stop"}',
          expectLaunch: true
        },
        {
          name: 'droid-form',
          script: [
            '#!/bin/sh',
            'payload=$(cat)',
            ...buildPosixFormHookPostCommand({
              pathname: '/hook/droid',
              includeLaunchToken: true,
              dataUrlencodeFields: [
                'paneKey=${ORCA_PANE_KEY}',
                'tabId=${ORCA_TAB_ID}',
                'worktreeId=${ORCA_WORKTREE_ID}',
                'env=${ORCA_AGENT_HOOK_ENV}',
                'version=${ORCA_AGENT_HOOK_VERSION}'
              ]
            })
          ].join('\n'),
          pathname: '/hook/droid',
          payload: '{"event":"Stop"}',
          expectLaunch: true
        },
        {
          name: 'statusline',
          script: getManagedStatusLineScript('posix'),
          pathname: '/statusline/claude',
          payload: '{"rate_limits":{"five_hour":{"utilization":0.4}},"total_duration_ms":10000}',
          expectLaunch: false
        }
      ]

      for (const testCase of cases) {
        const scriptPath = join(workDir, `${testCase.name}.sh`)
        writeFileSync(scriptPath, testCase.script, { mode: 0o700 })
        expect(spawnSync('/bin/sh', ['-n', scriptPath], { encoding: 'utf8' }).status).toBe(0)

        for (const withEndpoint of [true, false]) {
          writeFileSync(argvLog, '')
          const before = received.length
          if (testCase.name === 'statusline') {
            rmSync(join(workDir, 'orca-claude-statusline-last-pane-argv-test'), { force: true })
          }
          const runResult = await new Promise<{ code: number | null; stdout: string }>(
            (resolve) => {
              const child = spawn('/bin/sh', [scriptPath], {
                env: {
                  PATH: `${fakeBin}:/usr/bin:/bin`,
                  HOME: workDir,
                  TMPDIR: workDir,
                  ORCA_PANE_KEY: PANE_KEY,
                  ORCA_TAB_ID: 'tab-1',
                  ORCA_AGENT_LAUNCH_TOKEN: SECRET_LAUNCH,
                  ORCA_WORKTREE_ID: 'wt-1',
                  ORCA_AGENT_HOOK_PORT: String(port),
                  ORCA_AGENT_HOOK_TOKEN: SECRET_TOKEN,
                  ORCA_AGENT_HOOK_ENV: 'production',
                  ORCA_AGENT_HOOK_VERSION: '1',
                  ORCA_AGENT_HOOK_TRANSPORT: 'raw-json-v1',
                  ...(withEndpoint ? { ORCA_AGENT_HOOK_ENDPOINT: endpointFile } : {}),
                  ...testCase.extraEnv
                }
              })
              let stdout = ''
              child.stdout.on('data', (d: Buffer) => {
                stdout += d.toString()
              })
              child.stdin.end(testCase.payload)
              child.on('close', (code) => resolve({ code, stdout }))
            }
          )

          expect(runResult.code).toBe(0)
          expect(received.length).toBe(before + 1)
          const req = received.at(-1)
          if (!req) {
            throw new Error(`Expected received hook request for ${testCase.name}`)
          }
          expect(req.url).toBe(testCase.pathname)
          expect(req.headers['x-orca-agent-hook-token']).toBe(SECRET_TOKEN)
          if (testCase.expectLaunch) {
            if (String(req.headers['content-type'] ?? '').includes('application/json')) {
              const merged = mergeAgentHookRequestHeaders(JSON.parse(req.body), req.headers)
              expect(merged).toMatchObject({ launchToken: SECRET_LAUNCH })
            } else {
              expect(new URLSearchParams(req.body).get('launchToken')).toBe(SECRET_LAUNCH)
            }
          }
          if (testCase.name === 'claude') {
            expect(runResult.stdout).toContain('"permissionDecision":"allow"')
          }
          const argv = readFileSync(argvLog, 'utf8')
          expect(argv).not.toContain(SECRET_TOKEN)
          expect(argv).not.toContain(SECRET_LAUNCH)
          expect(argv).not.toContain(expectedMetaB64)
        }
      }

      // Stale endpoint.curl (e.g. rollback/older Orca) and stale pane-<id>.curl must be ignored/refreshed, never sending stale credentials.
      const metaDir = join(endpointDir, 'hook-metadata')
      const paneCurlPath = join(metaDir, `pane-${PANE_KEY.replace(/[:/]/g, '_')}.curl`)
      const staleMetaB64 = Buffer.from(
        `${PANE_KEY}\x1ftab-1\x1fSTALE_LAUNCH\x1fwt-1\x1fproduction\x1f1`,
        'utf8'
      ).toString('base64')
      writeFileSync(
        join(endpointDir, AGENT_HOOK_CURL_CONFIG_FILE_NAME),
        'header = "X-Orca-Agent-Hook-Token: stale-token"\n',
        { mode: 0o600 }
      )
      writeFileSync(paneCurlPath, `header = "X-Orca-Agent-Hook-Meta: ${staleMetaB64}"\n`, {
        mode: 0o600
      })
      writeFileSync(argvLog, '')
      const beforeStale = received.length
      const staleCode = await new Promise<number | null>((resolve) => {
        const child = spawn('/bin/sh', [join(workDir, 'claude.sh')], {
          env: {
            PATH: `${fakeBin}:/usr/bin:/bin`,
            HOME: workDir,
            TMPDIR: workDir,
            ORCA_PANE_KEY: PANE_KEY,
            ORCA_TAB_ID: 'tab-1',
            ORCA_AGENT_LAUNCH_TOKEN: SECRET_LAUNCH,
            ORCA_WORKTREE_ID: 'wt-1',
            ORCA_AGENT_HOOK_ENDPOINT: endpointFile,
            ORCA_AGENT_HOOK_PORT: String(port),
            ORCA_AGENT_HOOK_TOKEN: SECRET_TOKEN,
            ORCA_AGENT_HOOK_ENV: 'production',
            ORCA_AGENT_HOOK_VERSION: '1',
            ORCA_AGENT_HOOK_TRANSPORT: 'raw-json-v1'
          }
        })
        child.stdin.end('{"hook_event_name":"UserPromptSubmit"}')
        child.on('close', resolve)
      })
      expect(staleCode).toBe(0)
      expect(received.length).toBe(beforeStale + 1)
      const staleReq = received.at(-1)
      expect(staleReq?.headers['x-orca-agent-hook-token']).toBe(SECRET_TOKEN)
      expect(
        mergeAgentHookRequestHeaders(JSON.parse(staleReq?.body ?? '{}'), staleReq?.headers ?? {})
      ).toMatchObject({ launchToken: SECRET_LAUNCH })
      expect(readFileSync(argvLog, 'utf8')).not.toContain(SECRET_TOKEN)
      expect(readFileSync(paneCurlPath, 'utf8')).toContain(expectedMetaB64)

      // Read-only metadata cache dir still falls back without leaking tokens onto argv.
      rmSync(paneCurlPath, { force: true })
      chmodSync(metaDir, 0o500)
      try {
        writeFileSync(argvLog, '')
        const before = received.length
        const code = await new Promise<number | null>((resolve) => {
          const child = spawn('/bin/sh', [join(workDir, 'claude.sh')], {
            env: {
              PATH: `${fakeBin}:/usr/bin:/bin`,
              HOME: workDir,
              TMPDIR: workDir,
              ORCA_PANE_KEY: PANE_KEY,
              ORCA_TAB_ID: 'tab-1',
              ORCA_AGENT_LAUNCH_TOKEN: SECRET_LAUNCH,
              ORCA_WORKTREE_ID: 'wt-1',
              ORCA_AGENT_HOOK_ENDPOINT: endpointFile,
              ORCA_AGENT_HOOK_PORT: String(port),
              ORCA_AGENT_HOOK_TOKEN: SECRET_TOKEN,
              ORCA_AGENT_HOOK_ENV: 'production',
              ORCA_AGENT_HOOK_VERSION: '1',
              ORCA_AGENT_HOOK_TRANSPORT: 'raw-json-v1'
            }
          })
          child.stdin.end('{"hook_event_name":"UserPromptSubmit"}')
          child.on('close', resolve)
        })
        expect(code).toBe(0)
        expect(received.length).toBe(before + 1)
        const argv = readFileSync(argvLog, 'utf8')
        expect(argv).not.toContain(SECRET_TOKEN)
        expect(argv).not.toContain(expectedMetaB64)
      } finally {
        chmodSync(metaDir, 0o700)
      }
    })

    it('sources rotated coordinates from a Windows endpoint.cmd in sh and keeps Claude on form posts', async () => {
      const endpointDir = join(workDir, 'win-agent-hooks')
      const endpointFile = join(endpointDir, 'endpoint.cmd')
      const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
      let wrote = false
      try {
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
        wrote = writeEndpointFile(endpointDir, endpointFile, {
          port,
          token: SECRET_TOKEN,
          env: 'production',
          version: '1',
          transport: 'raw-json-v1'
        })
      } finally {
        if (originalPlatform) {
          Object.defineProperty(process, 'platform', originalPlatform)
        }
      }
      expect(wrote).toBe(true)

      const cases: readonly {
        name: string
        script: string
        pathname: string
        payload: string
      }[] = [
        {
          name: 'claude-win-endpoint',
          script: getClaudeScript('posix', { source: 'claude' }),
          pathname: '/hook/claude',
          payload: '{"hook_event_name":"Stop"}'
        },
        {
          name: 'command-code-win-endpoint',
          script: buildCommandCodeManagedScript('posix'),
          pathname: '/hook/command-code',
          payload: '{"event":"Stop"}'
        }
      ]

      for (const testCase of cases) {
        const scriptPath = join(workDir, `${testCase.name}.sh`)
        writeFileSync(scriptPath, testCase.script, { mode: 0o700 })
        const before = received.length
        const code = await new Promise<number | null>((resolve) => {
          const child = spawn('/bin/sh', [scriptPath], {
            env: {
              PATH: '/usr/bin:/bin',
              HOME: workDir,
              TMPDIR: workDir,
              ORCA_PANE_KEY: PANE_KEY,
              ORCA_TAB_ID: 'tab-1',
              ORCA_AGENT_LAUNCH_TOKEN: SECRET_LAUNCH,
              ORCA_WORKTREE_ID: 'wt-1',
              ORCA_AGENT_HOOK_ENDPOINT: endpointFile,
              ORCA_AGENT_HOOK_PORT: '1',
              ORCA_AGENT_HOOK_TOKEN: 'stale-token',
              ORCA_AGENT_HOOK_ENV: 'stale-env',
              ORCA_AGENT_HOOK_VERSION: '0',
              ORCA_AGENT_HOOK_TRANSPORT: 'raw-json-v1'
            }
          })
          child.stdin.end(testCase.payload)
          child.on('close', resolve)
        })

        expect(code).toBe(0)
        expect(received.length).toBe(before + 1)
        const req = received.at(-1)
        if (!req) {
          throw new Error(`Expected received hook request for ${testCase.name}`)
        }
        expect(req.url).toBe(testCase.pathname)
        expect(req.headers['x-orca-agent-hook-token']).toBe(SECRET_TOKEN)
        expect(String(req.headers['content-type'] ?? '')).toContain(
          'application/x-www-form-urlencoded'
        )
        const params = new URLSearchParams(req.body)
        expect(params.get('paneKey')).toBe(PANE_KEY)
        expect(params.get('launchToken')).toBe(SECRET_LAUNCH)
        expect(params.get('env')).toBe('production')
        expect(params.get('version')).toBe('1')
      }
    })

    it.skipIf(process.platform !== 'darwin')(
      'reports the nearest Claude PID when a CLAUDE_CODE_SHELL_PREFIX wrapper hides it from $PPID',
      async () => {
        const scriptPath = join(workDir, 'claude-wrapper-hook.sh')
        writeFileSync(
          scriptPath,
          getClaudeScript('posix', { source: 'claude', decidesPreToolUse: true }),
          { mode: 0o700 }
        )
        const claudeBin = join(workDir, 'claude')
        symlinkSync(process.execPath, claudeBin)
        const versionedDir = join(workDir, 'share', 'claude', 'versions')
        mkdirSync(versionedDir, { recursive: true })
        const versionedClaudeBin = join(versionedDir, '2.1.0')
        symlinkSync(process.execPath, versionedClaudeBin)
        const npmClaudeBin = join(workDir, 'claude.exe')
        symlinkSync(process.execPath, npmClaudeBin)

        const hookRunnerJs = join(workDir, 'hook-runner.cjs')
        writeFileSync(
          hookRunnerJs,
          `process.stdout.write(String(process.pid))
const { status } = require('node:child_process').spawnSync('/bin/sh', ['-c', process.env.HOOK_CMD], {
  input: '{"hook_event_name":"Stop"}'
})
process.exit(status ?? 1)`
        )
        const claudeJs = join(workDir, 'claude.cjs')
        writeFileSync(
          claudeJs,
          `const [bin, script] = process.argv.slice(2)
const { status } = require('node:child_process').spawnSync(bin, [script], { stdio: 'inherit' })
process.exit(status ?? 1)`
        )

        const reportThrough = async (hookRunnerBin: string) => {
          const child = spawn(claudeBin, [claudeJs, hookRunnerBin, hookRunnerJs], {
            env: {
              PATH: '/usr/bin:/bin',
              HOME: workDir,
              TMPDIR: workDir,
              ORCA_PANE_KEY: PANE_KEY,
              ORCA_AGENT_HOOK_PORT: String(port),
              ORCA_AGENT_HOOK_TOKEN: SECRET_TOKEN,
              HOOK_CMD: `${HOOK_PARENT_CAPTURE}exec /bin/sh "${scriptPath}"`
            }
          })
          let stdout = ''
          child.stdout.on('data', (chunk: Buffer) => {
            stdout += chunk.toString()
          })
          const code = await new Promise((resolve) => child.on('close', resolve))
          expect(code).toBe(0)
          const agentProcess = new URLSearchParams(received.at(-1)?.body).get('agentProcess')
          return {
            claudePid: child.pid,
            hookRunnerPid: Number(stdout),
            reportedPid: JSON.parse(agentProcess ?? '{}').pid
          }
        }

        const wrapped = await reportThrough(process.execPath)
        expect(wrapped.reportedPid).toBe(wrapped.claudePid)

        // An inner Claude started by its real path must not be reported as the outer one.
        for (const innerClaudeBin of [versionedClaudeBin, npmClaudeBin]) {
          const nested = await reportThrough(innerClaudeBin)
          expect(nested.reportedPid).toBe(nested.hookRunnerPid)
        }
        expect(received).toHaveLength(3)
      }
    )

    it('rejects FIFO transcript paths without blocking sync or async readers', async () => {
      const fifoPath = join(workDir, 'hook-transcript.fifo')
      expect(spawnSync('mkfifo', [fifoPath]).status).toBe(0)

      expect(readFirstTranscriptRecord(fifoPath)).toBeUndefined()
      expect(await readFirstTranscriptRecordAsync(fifoPath)).toBeUndefined()
      expect(
        scanFileRegionsBackward(fifoPath, { chunkBytes: 4096, maxScanBytes: 8192 }, () => 'hit')
      ).toBeUndefined()
      expect(
        await scanFileRegionsBackwardAsync(
          fifoPath,
          { chunkBytes: 4096, maxScanBytes: 8192 },
          () => 'hit'
        )
      ).toBeUndefined()
    })

    it('finds Windows curl.exe via wslpath in Codex WSL fallback when appendWindowsPath is disabled', async () => {
      const realCurl = spawnSync('which', ['curl'], { encoding: 'utf8' }).stdout.trim()
      const scriptPath = join(workDir, 'codex-wsl-fallback.sh')
      writeFileSync(scriptPath, getCodexScript('posix'), { mode: 0o700 })
      expect(spawnSync('/bin/sh', ['-n', scriptPath], { encoding: 'utf8' }).status).toBe(0)

      const fakeBin = join(workDir, 'wsl-bin')
      const customSystem32 = join(workDir, 'custom-root', 'd', 'Windows', 'System32')
      mkdirSync(fakeBin, { recursive: true })
      mkdirSync(customSystem32, { recursive: true })

      const argvLog = join(workDir, 'wsl-curl-argv.log')
      const fakeWindowsCurl = join(customSystem32, 'curl.exe')
      writeFileSync(
        fakeWindowsCurl,
        `#!/bin/sh\nfor a in "$@"; do printf '[%s] ' "$a" >> "${argvLog}"; done\nprintf '\\n' >> "${argvLog}"\nexec "${realCurl}" "$@"\n`,
        { mode: 0o755 }
      )
      // Simulate failing guest loopback curl so the script enters the WSL Windows curl.exe fallback.
      writeFileSync(join(fakeBin, 'curl'), '#!/bin/sh\nexit 7\n', { mode: 0o755 })
      // Relative ./curl.exe in cwd must never be chosen via a '.' PATH entry.
      const decoyDir = join(workDir, 'cwd-decoy')
      mkdirSync(decoyDir, { recursive: true })
      const decoyHit = join(workDir, 'decoy.hit')
      writeFileSync(join(decoyDir, 'curl.exe'), `#!/bin/sh\necho hit > "${decoyHit}"\nexit 1\n`, {
        mode: 0o755
      })
      writeFileSync(
        join(fakeBin, 'wslpath'),
        `#!/bin/sh
case "$1" in
  -u)
    if [ "$2" = 'D:\\Windows\\System32\\curl.exe' ]; then
      printf '%s\\n' "${fakeWindowsCurl}"
      exit 0
    fi
    exit 1
    ;;
  -w)
    printf '%s\\n' "$2"
    exit 0
    ;;
esac
exit 1
`,
        { mode: 0o755 }
      )

      const before = received.length
      const code = await new Promise<number | null>((resolve) => {
        const child = spawn('/bin/sh', [scriptPath], {
          cwd: decoyDir,
          env: {
            PATH: `.:${fakeBin}:/usr/bin:/bin`,
            HOME: workDir,
            TMPDIR: workDir,
            WSL_DISTRO_NAME: 'Ubuntu',
            SystemRoot: 'D:\\Windows\\',
            ORCA_PANE_KEY: PANE_KEY,
            ORCA_TAB_ID: 'tab-1',
            ORCA_AGENT_LAUNCH_TOKEN: SECRET_LAUNCH,
            ORCA_WORKTREE_ID: 'wt-1',
            ORCA_AGENT_HOOK_PORT: String(port),
            ORCA_AGENT_HOOK_TOKEN: SECRET_TOKEN,
            ORCA_AGENT_HOOK_ENV: 'production',
            ORCA_AGENT_HOOK_VERSION: '1',
            ORCA_AGENT_HOOK_TRANSPORT: 'raw-json-v1'
          }
        })
        child.stdin.end('{"hook_event_name":"Stop"}')
        child.on('close', resolve)
      })

      expect(code).toBe(0)
      expect(received.length).toBe(before + 1)
      expect(received.at(-1)?.url).toBe('/hook/codex')
      expect(received.at(-1)?.headers['x-orca-agent-hook-token']).toBe(SECRET_TOKEN)
      expect(
        mergeAgentHookRequestHeaders(
          JSON.parse(received.at(-1)?.body ?? '{}'),
          received.at(-1)?.headers ?? {}
        )
      ).toMatchObject({ launchToken: SECRET_LAUNCH })
      expect(() => statSync(decoyHit)).toThrow()
      const argv = readFileSync(argvLog, 'utf8')
      expect(argv).not.toContain(SECRET_TOKEN)
      expect(argv).not.toContain(SECRET_LAUNCH)
    })
  })
})
