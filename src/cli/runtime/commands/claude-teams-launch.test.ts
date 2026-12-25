import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CORE_HANDLERS } from './cli-lifecycle-handlers'
import { RuntimeClient } from '../client'

const dirsToClean: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
  while (dirsToClean.length > 0) {
    rmSync(dirsToClean.pop()!, { recursive: true, force: true })
  }
})

function setupFakeClaude() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-claude-teams-cli-'))
  dirsToClean.push(dir)
  const recordFile = join(dir, 'record.json')
  const claudeBin = join(dir, 'claude')
  writeFileSync(
    claudeBin,
    `#!/usr/bin/env node
const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(recordFile)}, JSON.stringify({
  argv: process.argv.slice(2),
  env: {
    CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
    TMUX: process.env.TMUX,
    TMUX_PANE: process.env.TMUX_PANE,
    ORCA_AGENT_TEAMS_SHIM_BIN: process.env.ORCA_AGENT_TEAMS_SHIM_BIN,
    ORCA_AGENT_TEAMS_SHIM_DIR: process.env.ORCA_AGENT_TEAMS_SHIM_DIR,
    ORCA_AGENT_TEAMS_TEAM_ID: process.env.ORCA_AGENT_TEAMS_TEAM_ID,
    PATH: process.env.PATH
  }
}))
`,
    'utf8'
  )
  chmodSync(claudeBin, 0o755)
  vi.stubEnv('ORCA_PANE_KEY', 'tab-1:leaf-1')
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH ?? ''}`)
  vi.stubEnv('TMUX', '')
  delete process.env.TMUX
  return { dir, recordFile }
}

async function runHandler(launch: Record<string, unknown>, rawArgs: string[] = []) {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req_1',
    ok: true,
    result: { launch },
    _meta: { runtimeId: 'rt_test' }
  })
  await CORE_HANDLERS['claude-teams']({
    flags: new Map(),
    client,
    cwd: '/tmp',
    json: false,
    rawArgs
  })
}

describe.skipIf(process.platform === 'win32')('claude-teams CLI launch compatibility', () => {
  it('passes --teammate-mode in-process when a newer app returns an in-process fallback', async () => {
    const { recordFile } = setupFakeClaude()
    await runHandler(
      {
        env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1', CLAUDE_CONFIG_DIR: '/homes/b' },
        envToDelete: [],
        teammateMode: 'in-process'
      },
      ['--resume', 'sess-1']
    )

    const recorded = JSON.parse(readFileSync(recordFile, 'utf8'))
    expect(recorded.argv).toEqual(['--teammate-mode', 'in-process', '--resume', 'sess-1'])
    expect(recorded.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS).toBe('1')
    expect(recorded.env.CLAUDE_CONFIG_DIR).toBe('/homes/b')
    expect(recorded.env.TMUX).toBeUndefined()
  })

  it('passes --teammate-mode auto when an older app returns a valid shim without teammateMode', async () => {
    const { dir, recordFile } = setupFakeClaude()
    await runHandler({
      env: {
        CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
        TMUX: '/tmp/orca-claude-agent-teams/team-1,0,1',
        TMUX_PANE: '%1',
        ORCA_AGENT_TEAMS_TEAM_ID: 'team-1',
        ORCA_AGENT_TEAMS_SHIM_DIR: '/shim',
        ORCA_AGENT_TEAMS_SHIM_BIN: '/bin/orca',
        PATH: `${dir}${delimiter}/shim${delimiter}${process.env.PATH ?? ''}`
      }
    })

    const recorded = JSON.parse(readFileSync(recordFile, 'utf8'))
    expect(recorded.argv).toEqual(['--teammate-mode', 'auto'])
    expect(recorded.env.TMUX).toBe('/tmp/orca-claude-agent-teams/team-1,0,1')
    expect(recorded.env.ORCA_AGENT_TEAMS_SHIM_BIN).toBe('/bin/orca')
  })

  it('falls back to in-process and strips dead shim env when an older app omits ORCA_AGENT_TEAMS_SHIM_BIN', async () => {
    const { dir, recordFile } = setupFakeClaude()
    await runHandler({
      env: {
        CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
        CLAUDE_CONFIG_DIR: '/homes/b',
        TMUX: '/tmp/orca-claude-agent-teams/team-dead,0,1',
        TMUX_PANE: '%1',
        TERM: 'screen-256color',
        COLORTERM: 'truecolor',
        ORCA_AGENT_TEAMS_TEAM_ID: 'team-dead',
        ORCA_AGENT_TEAMS_TOKEN: 'secret',
        ORCA_AGENT_TEAMS_LEADER_PANE: '%1',
        ORCA_AGENT_TEAMS_SHIM_DIR: '/dead-shim',
        PATH: `/dead-shim${delimiter}${dir}${delimiter}${process.env.PATH ?? ''}`
      }
    })

    const recorded = JSON.parse(readFileSync(recordFile, 'utf8'))
    expect(recorded.argv).toEqual(['--teammate-mode', 'in-process'])
    expect(recorded.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS).toBe('1')
    expect(recorded.env.CLAUDE_CONFIG_DIR).toBe('/homes/b')
    expect(recorded.env.TMUX).toBeUndefined()
    expect(recorded.env.TMUX_PANE).toBeUndefined()
    expect(recorded.env.ORCA_AGENT_TEAMS_TEAM_ID).toBeUndefined()
    expect(recorded.env.ORCA_AGENT_TEAMS_SHIM_DIR).toBeUndefined()
    expect(recorded.env.PATH.split(delimiter)).not.toContain('/dead-shim')
  })

  it('preserves an explicit user --teammate-mode argument', async () => {
    const { recordFile } = setupFakeClaude()
    await runHandler(
      {
        env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' },
        teammateMode: 'in-process'
      },
      ['--teammate-mode=tmux']
    )

    const recorded = JSON.parse(readFileSync(recordFile, 'utf8'))
    expect(recorded.argv).toEqual(['--teammate-mode=tmux'])
  })
})
