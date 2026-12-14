import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { acpReopenTakeover } from '../acp/session/start/acp-session-reopen-failure'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { providerDiagnosticOf } from '../../shared/agent-session/failures/agent-session-failure'
import {
  classifyAntigravityAuthError,
  parseAntigravityOAuthNetworkErrorFromLog,
  readAntigravityOAuthNetworkError,
  resolveAntigravityAcpLogTarget
} from './antigravity-oauth-network-error'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'orca-agy-oauth-net-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true })
  }
})

describe('parseAntigravityOAuthNetworkErrorFromLog', () => {
  it('extracts a clean network cause from agy token refresh DNS failure logs without redactor garbling', () => {
    const log = [
      'I1214 13:58:52.321237     102 boot.go:65] Booting backend (overlay=false)',
      'I1214 13:58:52.353832     301 keyring.go:60] keyringAuth: loaded token, expiry=2020-01-01 00:00:00 +0000 UTC expired=true',
      'W1214 13:58:52.354108     301 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host',
      'W1214 13:58:52.354123     301 keyring.go:71] keyringAuth: token validation failed due to network error (token may still be valid): Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host',
      'I1214 13:58:52.354130     102 boot.go:103] Silent sign-in failed; session requests fail with auth_required until the client signs in.'
    ].join('\n')

    expect(parseAntigravityOAuthNetworkErrorFromLog(log)).toEqual({
      detail: 'dial tcp: lookup oauth2.googleapis.com: no such host'
    })
  })

  it('returns null for revoked tokens, signed-out logs, or network errors superseded by a new boot or auth verdict', () => {
    const revoked = [
      'I1214 13:59:35.616400      60 boot.go:65] Booting backend (overlay=false)',
      'W1214 13:59:35.788398     313 browser.go:407] token refresh failed: oauth2: "invalid_grant" "Bad Request"',
      'I1214 13:59:35.788432     313 keyring.go:73] keyringAuth: saved token invalid: oauth2: "invalid_grant" "Bad Request"',
      'I1214 13:59:35.788450      60 boot.go:103] Silent sign-in failed; session requests fail with auth_required until the client signs in.'
    ].join('\n')
    expect(parseAntigravityOAuthNetworkErrorFromLog(revoked)).toBeNull()

    const appendedNewBoot = [
      'I1214 13:00:00.000000       1 Starting ACP server (pid 10)',
      'W1214 13:00:01.000000      10 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": EOF',
      'I1214 14:00:00.000000       1 Starting ACP server (pid 20)',
      'I1214 14:00:01.000000      20 boot.go:103] Silent sign-in failed; session requests fail with auth_required until the client signs in.'
    ].join('\n')
    expect(parseAntigravityOAuthNetworkErrorFromLog(appendedNewBoot)).toBeNull()

    const supersededByInvalid = [
      'I1214 14:00:00.000000      20 boot.go:65] Booting backend (overlay=false)',
      'W1214 14:00:01.000000      20 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": EOF',
      'I1214 14:00:02.000000      20 keyring.go:73] keyringAuth: saved token invalid: oauth2: "invalid_grant"'
    ].join('\n')
    expect(parseAntigravityOAuthNetworkErrorFromLog(supersededByInvalid)).toBeNull()

    const supersededByRefresh = [
      'I1214 14:00:00.000000      20 boot.go:65] Booting backend (overlay=false)',
      'W1214 14:00:01.000000      20 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": EOF',
      'I1214 14:00:05.000000      20 browser.go:420] token refreshed, new expiry=2026-12-14 15:00:00 +0000 UTC'
    ].join('\n')
    expect(parseAntigravityOAuthNetworkErrorFromLog(supersededByRefresh)).toBeNull()
  })

  it('redacts secrets, query URLs, and emails from the parsed network detail', () => {
    const log =
      'W1214 14:00:01.000000 20 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": proxy https://proxy.example/auth?token=secret123 for alice@example.com failed with ya29.a0AfB_secret_token_value'
    expect(parseAntigravityOAuthNetworkErrorFromLog(log)).toEqual({
      detail: 'proxy [redacted] for [redacted] failed with [redacted]'
    })
  })
})

describe('resolveAntigravityAcpLogTarget & readAntigravityOAuthNetworkError', () => {
  it('resolves slot log dirs and explicit --log-file overrides without tripping on boolean flags', () => {
    expect(
      resolveAntigravityAcpLogTarget({
        args: [
          'acp',
          '--dangerously-skip-permissions',
          '--gemini-dir',
          '/tmp/home/.gemini',
          '--app-data-dir',
          'sessions/slot-1'
        ],
        cwd: '/tmp/work',
        env: { HOME: '/tmp/home' }
      })
    ).toEqual({
      kind: 'dir',
      path: join(resolve('/tmp/work', '/tmp/home/.gemini'), 'sessions/slot-1', 'log')
    })

    expect(
      resolveAntigravityAcpLogTarget({
        args: ['acp', '--gemini-dir', '/tmp/home/.gemini', '--log-file=custom/agy.log'],
        cwd: '/tmp/work',
        env: { HOME: '/tmp/home' }
      })
    ).toEqual({ kind: 'file', path: resolve('/tmp/work', 'custom/agy.log') })
  })

  it('matches wrapped-process logs by launch mtime, ignores stale logs, and skips non-Google auth', async () => {
    const root = await makeTempDir()
    const geminiDir = join(root, '.gemini')
    const logDir = join(geminiDir, 'slot-1', 'log')
    await fs.mkdir(logDir, { recursive: true })
    const logFile = join(logDir, 'acp-server-20261214_140000-99999.log')
    await fs.writeFile(
      logFile,
      [
        'I1214 14:00:00.000000 1 boot.go:65] Booting backend (overlay=false)',
        'W1214 14:00:00.100000 1 browser.go:405] token refresh failed due to network error: Post "https://oauth2.googleapis.com/token": dial tcp: lookup oauth2.googleapis.com: no such host'
      ].join('\n')
    )
    const launchedAtMs = 1_700_000_000_000
    const freshTime = new Date(launchedAtMs)
    await fs.utimes(logFile, freshTime, freshTime)
    const args = ['acp', '--gemini-dir', geminiDir, '--app-data-dir', 'slot-1']

    // Forked wrapper PID (12345) differs from agy PID (99999), so fresh mtime matches.
    const classified = await classifyAntigravityAuthError(
      new AcpAgentError(-32000, 'Authentication required'),
      { args, cwd: root, env: { HOME: root }, pid: 12345, launchedAtMs }
    )
    expect(classified).toBeInstanceOf(AgentSessionAcquisitionRefusal)
    if (classified instanceof AgentSessionAcquisitionRefusal) {
      expect(classified.reason).toBe('antigravityAuthUnreachable')
    }
    expect(providerDiagnosticOf(classified)).toEqual({
      text: 'dial tcp: lookup oauth2.googleapis.com: no such host',
      audience: 'log'
    })

    // Non-Google auth methods are never reclassified as Google OAuth refresh failures.
    expect(
      await classifyAntigravityAuthError(new AcpAgentError(-32000, 'Authentication required'), {
        args,
        cwd: root,
        env: { HOME: root },
        pid: 12345,
        launchedAtMs,
        antigravityChatAuth: { method: 'gemini-api-key' }
      })
    ).toBeNull()

    // Logs older than the launch window are ignored.
    const oldTime = new Date(launchedAtMs - 60_000)
    await fs.utimes(logFile, oldTime, oldTime)
    expect(
      await readAntigravityOAuthNetworkError({
        args,
        cwd: root,
        env: { HOME: root },
        pid: 99999,
        launchedAtMs
      })
    ).toBeNull()
  })

  it('keeps the saved conversation instead of replacing it when reopen fails with antigravityAuthUnreachable', async () => {
    const refusal = new AgentSessionAcquisitionRefusal(
      "Antigravity couldn't reach Google to verify your sign-in.",
      'antigravityAuthUnreachable'
    )
    await expect(
      acpReopenTakeover(
        refusal,
        {
          sessionId: 'saved-conv-1',
          key: 'k1',
          mayBeUnsaved: async () => false,
          lossKeys: []
        },
        { over: false, now: 1, warn: () => {} }
      )
    ).rejects.toBe(refusal)
  })
})
