import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as osPolicy from '../../../claude/configuration/claude-os-policy-settings'
import * as loginShell from '../../../startup/shell-environment/login-shell-environment'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'

type Launch = Parameters<typeof assemblePtySpawnLaunchOptions>[0]

const OPT_OUT = JSON.stringify({ env: { DISABLE_AUTOUPDATER: '1' } })
let home: string

async function forcedPluginUpdates(
  files: Record<string, string> = {},
  overrides: Partial<Launch> & { userEnv?: Record<string, string> } = {}
): Promise<string | undefined> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(home, name)), { recursive: true })
    await writeFile(join(home, name), content)
  }
  const { userEnv = {}, ...input } = overrides
  const { spawnOptions } = await assemblePtySpawnLaunchOptions({
    args: {
      cols: 80,
      rows: 24,
      launchAgent: 'claude',
      launchConfig: { agentArgs: '', agentEnv: userEnv }
    },
    env: { ...userEnv, DISABLE_AUTOUPDATER: '1' },
    envToDelete: [],
    launchCommand: "claude 'fix it'",
    cwd: join(home, 'worktree'),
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
    ...input
  })
  expect(spawnOptions.env?.DISABLE_AUTOUPDATER).toBe('1')
  return spawnOptions.env?.FORCE_AUTOUPDATE_PLUGINS
}

function loginShellAnswers(status: 'captured' | 'fallback', env: NodeJS.ProcessEnv = {}): void {
  vi.spyOn(loginShell, 'captureLoginShellEnvironment').mockResolvedValue({ status, env })
}

// A Windows host also reads its registry policy, which this test cannot stand in for.
describe.skipIf(process.platform === 'win32')('Claude plugin updates in an Orca launch', () => {
  beforeEach(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), 'orca-claude-plugin-updates-')))
    await mkdir(join(home, 'worktree'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', join(home, 'managed'))
    for (const name of [
      'CLAUDE_CONFIG_DIR',
      'DISABLE_AUTOUPDATER',
      'DISABLE_UPDATES',
      'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
      'FORCE_AUTOUPDATE_PLUGINS'
    ]) {
      vi.stubEnv(name, undefined)
    }
    loginShellAnswers('captured')
    vi.spyOn(osPolicy, 'readClaudeMacOsPolicyPlist').mockResolvedValue(null)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  })

  it('keeps them on when nobody chose otherwise', async () => {
    expect(
      await forcedPluginUpdates({
        '.claude/settings.json': '{"env":{"DISABLE_UPDATES":"0"}}',
        // What Claude's native installer writes for everyone.
        '.claude.json': '{"autoUpdates": false, "autoUpdatesProtectedForNative": true}'
      })
    ).toBe('1')
  })

  it.each([
    ['managed/managed-settings.json', OPT_OUT],
    ['managed/managed-settings.d/10-org.json', OPT_OUT],
    ['managed/managed-settings.json', '{"policyHelper":{"path":"/opt/policy"}}'],
    ['managed/managed-settings.json', '{"policyHelpers":{"macos":{"path":"/opt/policy"}}}'],
    ['.claude/remote-settings.json', `{"settings":${OPT_OUT}}`],
    ['.claude/settings.json', OPT_OUT],
    ['.claude/settings.json', '{"env":{"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC":0}}'],
    ['.claude/settings.local.json', '{"env":{"DISABLE_UPDATES":"true"}}'],
    ['.claude/settings.json', '{not json'],
    ['.claude.json', '{"autoUpdates": false}'],
    ['worktree/.claude/settings.json', OPT_OUT],
    ['worktree/.claude/settings.local.json', OPT_OUT]
  ])('leaves them off when only %s says so: %s', async (file, content) => {
    expect(await forcedPluginUpdates({ [file]: content })).toBeUndefined()
  })

  it.each([OPT_OUT, `{"Settings":${OPT_OUT}}`, `{"Settings":${JSON.stringify(OPT_OUT)}}`])(
    'leaves them off when a macOS profile holds %s',
    async (profile) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      vi.spyOn(osPolicy, 'readClaudeMacOsPolicyPlist').mockResolvedValue(profile)
      expect(await forcedPluginUpdates()).toBeUndefined()
    }
  )

  it("reads a linked worktree's local settings from the main checkout", async () => {
    const gitDir = join(home, 'main/.git/worktrees/wt')
    const linked = {
      'main/.git/HEAD': 'ref: refs/heads/main\n',
      'main/.git/objects/.keep': '',
      'main/.git/worktrees/wt/commondir': '../..\n',
      'main/.git/worktrees/wt/gitdir': `${join(home, 'worktree/.git')}\n`,
      'worktree/.git': `gitdir: ${gitDir}\n`
    }
    expect(await forcedPluginUpdates(linked)).toBe('1')
    expect(
      await forcedPluginUpdates({ 'main/.claude/settings.local.json': OPT_OUT })
    ).toBeUndefined()
  })

  it("leaves them off when the user's shell or launch variables say so", async () => {
    expect(await forcedPluginUpdates({}, { userEnv: { DISABLE_AUTOUPDATER: '1' } })).toBeUndefined()
    expect(await forcedPluginUpdates({}, { userEnv: { disable_updates: '1' } })).toBeUndefined()
    expect(
      await forcedPluginUpdates({}, { launchCommand: 'claude --settings /opt/claude.json' })
    ).toBeUndefined()
    loginShellAnswers('captured', { DISABLE_AUTOUPDATER: '1' })
    expect(await forcedPluginUpdates()).toBeUndefined()
  })

  it('leaves them off when this host cannot tell', async () => {
    expect(await forcedPluginUpdates({}, { codexRuntime: 'wsl' })).toBeUndefined()
    expect(
      await forcedPluginUpdates(
        {},
        {
          args: {
            cols: 80,
            rows: 24,
            launchAgent: 'claude',
            connectionId: 'ssh-host',
            launchConfig: { agentArgs: '', agentEnv: {} }
          }
        }
      )
    ).toBeUndefined()
    loginShellAnswers('fallback')
    expect(await forcedPluginUpdates()).toBeUndefined()
  })
})
