import { describe, expect, it } from 'vitest'
import {
  buildNativeDeleteEnv,
  buildWslDeleteShellCommand,
  classifySessionDeleteResult,
  deleteArgs,
  deleteCodexSessionWithCli,
  deleteOpenCodeSessionWithCli
} from './session-delete-command'

describe('classifySessionDeleteResult', () => {
  it('treats a successful exit as deleted', () => {
    expect(classifySessionDeleteResult({ code: 0, output: '', timedOut: false })).toEqual({
      outcome: 'deleted'
    })
  })

  it('treats an already-missing session as gone', () => {
    expect(
      classifySessionDeleteResult({
        code: 1,
        output: "No active or archived session found matching 'x'",
        timedOut: false
      })
    ).toEqual({ outcome: 'not-found' })
    expect(
      classifySessionDeleteResult({ code: 1, output: 'Session not found: ses_x', timedOut: false })
    ).toEqual({ outcome: 'not-found' })
  })

  it('reports timeouts, spawn failures and other nonzero exits as failures', () => {
    expect(classifySessionDeleteResult({ code: null, output: '', timedOut: true })).toMatchObject({
      outcome: 'failed'
    })
    expect(
      classifySessionDeleteResult({
        code: null,
        output: '',
        timedOut: false,
        spawnError: 'spawn codex ENOENT'
      })
    ).toEqual({ outcome: 'failed', error: 'spawn codex ENOENT' })
    expect(
      classifySessionDeleteResult({ code: 1, output: 'failed to delete session', timedOut: false })
    ).toEqual({ outcome: 'failed', error: 'failed to delete session' })
  })
})

describe('session delete CLI argument safety', () => {
  it('rejects flag-like or malformed session IDs before spawning any process', async () => {
    expect(
      await deleteCodexSessionWithCli({
        homePath: '/tmp/codex',
        sessionId: '--force'
      })
    ).toEqual({ outcome: 'failed', error: 'Invalid Codex session ID.' })

    expect(
      await deleteOpenCodeSessionWithCli({
        dbPath: '/tmp/opencode.db',
        sessionId: '--help'
      })
    ).toEqual({ outcome: 'failed', error: 'Invalid OpenCode session ID.' })
  })

  it('quotes WSL env paths and args safely and selects opencode2 before opencode', () => {
    const uuid = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51'
    expect(deleteArgs('codex', uuid, false)).toEqual(['--no-daemon', 'delete', '--force', uuid])
    expect(deleteArgs('opencode', 'ses_1', false)).toEqual(['session', 'delete', 'ses_1'])
    expect(deleteArgs('opencode', 'ses_1', true)).toEqual([
      'session',
      'delete',
      'ses_1',
      '--standalone'
    ])

    const codexWsl = buildWslDeleteShellCommand('codex', "/home/o'neil/.codex", uuid)
    expect(codexWsl).toContain("CODEX_HOME='/home/o'\\''neil/.codex'")
    expect(codexWsl).toContain(`codex '--no-daemon' 'delete' '--force' '${uuid}'`)

    const opencodeWsl = buildWslDeleteShellCommand(
      'opencode',
      '/home/me/.local/share/opencode/opencode.db',
      'ses_1'
    )
    expect(opencodeWsl).toContain("OPENCODE_DB='/home/me/.local/share/opencode/opencode.db'")
    expect(opencodeWsl).toContain("XDG_DATA_HOME='/home/me/.local/share'")
    expect(opencodeWsl).toContain('command -v opencode2')
  })

  it('clears and overrides store env keys case-insensitively on Windows only', () => {
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      codex_home: 'C:\\stale-codex',
      OpenCode_Db: 'C:\\stale\\opencode.db',
      xdg_data_home: 'C:\\stale-xdg'
    }

    const clearedWin = buildNativeDeleteEnv(
      baseEnv,
      {},
      ['CODEX_HOME', 'OPENCODE_DB', 'XDG_DATA_HOME'],
      'win32'
    )
    expect(clearedWin).toEqual({ PATH: '/usr/bin' })

    const overriddenWin = buildNativeDeleteEnv(
      baseEnv,
      { CODEX_HOME: 'C:\\target-codex', OPENCODE_DB: 'C:\\target\\opencode.db' },
      [],
      'win32'
    )
    expect(overriddenWin).toEqual({
      PATH: '/usr/bin',
      xdg_data_home: 'C:\\stale-xdg',
      CODEX_HOME: 'C:\\target-codex',
      OPENCODE_DB: 'C:\\target\\opencode.db'
    })

    const clearedPosix = buildNativeDeleteEnv(
      { ...baseEnv, CODEX_HOME: '/upper-codex' },
      {},
      ['CODEX_HOME'],
      'linux'
    )
    expect(clearedPosix).toEqual(baseEnv)
  })
})
