import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitBash from '../../../pty/shell-startup/git-bash'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { getDefaultSettings } from '#shared/orca-profiles/constants'

const assemble = (overrides: Partial<Parameters<typeof assemblePtySpawnLaunchOptions>[0]> = {}) =>
  assemblePtySpawnLaunchOptions({
    args: { cols: 80, rows: 24, launchAgent: 'claude' },
    env: {},
    envToDelete: [],
    launchCommand: 'claude --dangerously-skip-permissions',
    cwd: undefined,
    isDaemonHostSpawn: true,
    preAdoptedStablePane: false,
    isNewSession: true,
    codexRuntime: 'host',
    expectedWslDistro: null,
    requestedAgentTeamsPath: undefined,
    selectedCodexHomePath: null,
    shellOverride: undefined,
    paneKey: null,
    sessionId: undefined,
    spawnIntent: undefined,
    store: undefined,
    claudeAuth: null,
    ...overrides
  })

const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

beforeEach(() => {
  // A root CI container may export these; the gate must be tested apart from the runner's env.
  vi.stubEnv('IS_SANDBOX', '')
  vi.stubEnv('CLAUDE_CODE_BUBBLEWRAP', '')
})

afterEach(() => {
  stubPlatform(originalPlatform)
  setAgentFullAccessPolicy(() => false)
  gitBash.setGitBashAvailabilityCacheForTests(null)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each([
  [FLOATING_TERMINAL_WORKTREE_ID, true, false],
  ['repo::/worktree', true, true],
  ['folder:/workspace', true, true],
  ['repo::/worktree', false, false]
])(
  'isolates shell history for %s with the setting %s: %s',
  async (worktreeId, setting, expected) => {
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, worktreeId },
      launchCommand: undefined,
      historyIsolationEnabled: setting
    })
    expect(spawnOptions.historyIsolationEnabled).toBe(expected)
  }
)

describe('a team that blocks full access', () => {
  it('starts no agent with it, even when the rule arrives while the launch is prepared', async () => {
    let blocked = false
    setAgentFullAccessPolicy(() => blocked)
    const launch = assemble()
    const goose = assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose',
      env: { GOOSE_MODE: 'auto', KEEP: '1' }
    })
    blocked = true
    expect((await launch).spawnOptions.command).toBe('claude')
    const { env, spawnOptions } = await goose
    expect(env).toMatchObject({ KEEP: '1' })
    expect(env).not.toHaveProperty('GOOSE_MODE')
    expect(spawnOptions.env).toBe(env)
  })

  it.each([
    ['auto', true],
    ['approve', false]
  ])('drops an inherited GOOSE_MODE=%s: %s', async (mode, dropped) => {
    vi.stubEnv('GOOSE_MODE', mode)
    setAgentFullAccessPolicy(() => true)
    const { spawnOptions } = await assemble({
      args: { cols: 80, rows: 24, launchAgent: 'goose' },
      launchCommand: 'goose'
    })
    expect(spawnOptions.envToDelete?.includes('GOOSE_MODE')).toBe(dropped)
  })
})

// Codex 0.180 records these with every turn, and when /permissions changes one between turns.
const codexSettings = (settings: string) =>
  `{"type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{${settings}}}}`
const FULL_ACCESS = codexSettings(
  '"approval_policy":"never","approvals_reviewer":"user","permission_profile":{"type":"disabled"}'
)
const READ_ONLY = codexSettings(
  '"approval_policy":"on-request","approvals_reviewer":"user","permission_profile":{"type":"managed","file_system":{"type":"restricted","entries":[{"path":{"type":"special","value":{"kind":"root"}},"access":"read"}]},"network":"restricted"},"active_permission_profile":{"id":":read-only"}'
)
const APPROVE_FOR_ME = codexSettings(
  '"approval_policy":"on-request","approvals_reviewer":"auto_review","permission_profile":{"type":"managed","file_system":{"type":"restricted","entries":[]},"network":"restricted"},"active_permission_profile":{"id":":workspace"}'
)

// Without a named permission Codex starts the terminal's next thread (/clear) from config.toml, so
// Ask could become unrestricted; naming a stale one would hand full access back (#10886).
it('resumes a Codex thread with the permission it has now, if Orca may still give it', async () => {
  const id = '01a2c1ba-4a3c-7102-866c-dafe9f4464a8'
  const dir = await mkdtemp(join(tmpdir(), 'orca-codex-permission-'))
  const transcriptPath = join(dir, `rollout-2026-12-29T19-57-39-${id}.jsonl`)
  const resumed = async (
    records: string[],
    agentPermissionDefault: 'full-access' | 'ask',
    codex = 'codex'
  ) => {
    await writeFile(transcriptPath, `${records.join('\n')}\n`)
    const { launchCommand } = await assemble({
      args: {
        cols: 80,
        rows: 24,
        launchAgent: 'codex',
        resumeProviderSession: { key: 'session_id', id, transcriptPath }
      },
      launchCommand: `${codex} resume ${id}`,
      getSettings: () => ({ ...getDefaultSettings(dir), agentPermissionDefault })
    })
    return launchCommand?.replaceAll(/['"]/g, '').replace(` resume ${id}`, '')
  }
  try {
    expect(await resumed([FULL_ACCESS], 'full-access')).toBe(
      'codex --dangerously-bypass-approvals-and-sandbox'
    )
    expect(await resumed([FULL_ACCESS], 'ask')).toBe('codex')
    for (const option of ['-c ', '-c', '--config ', '--config=']) {
      const sandboxed = `codex ${option}sandbox_mode=workspace-write`
      expect(await resumed([FULL_ACCESS], 'full-access', sandboxed)).toBe(sandboxed)
    }
    // Changed in Codex after its last turn.
    expect(await resumed([FULL_ACCESS, READ_ONLY], 'full-access')).toBe(
      'codex -a on-request -s read-only -c approvals_reviewer=user'
    )
    // No option states this one, so Codex restores it alone.
    expect(await resumed([FULL_ACCESS, APPROVE_FOR_ME], 'full-access')).toBe('codex')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
