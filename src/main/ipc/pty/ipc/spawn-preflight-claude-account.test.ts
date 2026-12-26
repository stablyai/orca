import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { CLAUDE_PROFILE_POINTER_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { preparePtyIpcSpawnPreflight } from './spawn-preflight'
import { createPtyIpcSpawnState, type PtyIpcSpawnState } from './spawn-state'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from './spawn-types'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: false } }))

const WORKTREE_ID = 'repo-1::/work/repo-1'

const PINNED_PREPARATION: ClaudeRuntimeAuthPreparation = {
  configDir: '/profiles/acct-1/home',
  envPatch: { CLAUDE_CONFIG_DIR: '/profiles/acct-1/home' },
  provenance: 'profile:acct-1:pinned',
  pinnedAccountId: 'acct-1'
}

function buildPreflightCtx(input: {
  args: Partial<PtySpawnIpcArgs>
  prepareClaudeAuth: PtySpawnIpcDeps['prepareClaudeAuth']
}): PtyIpcSpawnState {
  const repo = { id: 'repo-1', agentAccounts: { claude: { mode: 'account', accountId: 'acct-1' } } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preflight and env assembly only read the members stubbed here; the rest belong to later spawn stages this test never runs.
  const deps = {
    prepareClaudeAuth: input.prepareClaudeAuth,
    store: { getRepo: (repoId: string) => (repoId === 'repo-1' ? repo : undefined) },
    transitionSpawnHiddenRendererPtyDeliveryState: vi.fn(),
    assertWorkspaceAcceptsNewPty: () => undefined,
    assertFolderWorkspacePtyPathUsable: vi.fn(),
    resolvePtySpawnStartupCwd: (_worktreeId: string | undefined, cwd: string | undefined) => cwd,
    localStartupCwdDirectoryExists: () => true,
    prepareCodexResumeHome: () => null,
    noCodexResumeLaunch: (command: string | undefined) => ({ command }),
    stripSequencedStartupResumeArgv: (env: Record<string, string> | undefined) => env
  } as unknown as PtySpawnIpcDeps
  return createPtyIpcSpawnState(deps, {
    cols: 80,
    rows: 24,
    worktreeId: WORKTREE_ID,
    ...input.args
  })
}

describe('renderer pty spawn preflight: project Claude account', () => {
  afterEach(() => {
    installClaudeProfileRouter(undefined)
  })

  it('pins a fresh Claude launch to the project account', async () => {
    const prepareClaudeAuth = vi.fn(async () => PINNED_PREPARATION)
    const ctx = buildPreflightCtx({
      args: { command: 'claude', launchAgent: 'claude' },
      prepareClaudeAuth
    })

    await preparePtyIpcSpawnPreflight(ctx)

    expect(prepareClaudeAuth).toHaveBeenCalledWith(expect.anything(), { accountId: 'acct-1' })
    expect(ctx.claudeAuth?.pinnedAccountId).toBe('acct-1')
  })

  it("pins a folder-placed section launch to its section's project account", async () => {
    const prepareClaudeAuth = vi.fn(async () => PINNED_PREPARATION)
    const ctx = buildPreflightCtx({
      args: {
        command: 'claude',
        launchAgent: 'claude',
        worktreeId: 'folder:fw-1',
        trustWorktreeId: WORKTREE_ID
      },
      prepareClaudeAuth
    })

    await preparePtyIpcSpawnPreflight(ctx)

    expect(prepareClaudeAuth).toHaveBeenCalledWith(expect.anything(), { accountId: 'acct-1' })
  })

  it("keeps a pinned leader's teammates in-process when its launch recorded native panes", async () => {
    const deadTeamEnv = {
      KEEP: 'yes',
      TMUX: '/tmp/orca-claude-agent-teams/team-0,0,1',
      ORCA_AGENT_TEAMS_TEAM_ID: 'team-0',
      ORCA_AGENT_TEAMS_TOKEN: 'dead'
    }
    const recorded = 'claude --teammate-mode auto --resume s-1'
    const ctx = buildPreflightCtx({
      args: {
        command: recorded,
        launchAgent: 'claude',
        env: deadTeamEnv,
        launchConfig: { agentCommand: recorded, agentArgs: '', agentEnv: deadTeamEnv }
      },
      prepareClaudeAuth: vi.fn(async () => PINNED_PREPARATION)
    })

    await preparePtyIpcSpawnPreflight(ctx)

    const kept = 'claude --teammate-mode in-process --resume s-1'
    expect(ctx.args.command).toBe(kept)
    expect(ctx.args.launchConfig?.agentCommand).toBe(kept)
    expect(ctx.args.env).toEqual({ KEEP: 'yes' })
    expect(ctx.args.launchConfig?.agentEnv).toEqual({ KEEP: 'yes' })
  })

  it('leaves a non-Claude spawn unpinned', async () => {
    const prepareClaudeAuth = vi.fn(async () => PINNED_PREPARATION)
    const ctx = buildPreflightCtx({ args: { command: 'zsh' }, prepareClaudeAuth })

    await preparePtyIpcSpawnPreflight(ctx)

    expect(ctx.claudeAuth).toBeNull()
    expect(prepareClaudeAuth).not.toHaveBeenCalled()
  })

  it("keeps the selected account's pointer off a pinned pane but not off an unpinned one", async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal env assembly only calls terminalEnv on the installed router.
    installClaudeProfileRouter({
      terminalEnv: () => ({ [CLAUDE_PROFILE_POINTER_ENV]: '/profiles/selected-host' })
    } as unknown as ClaudeProfileRouter)
    const prepareClaudeAuth = vi.fn(async () => PINNED_PREPARATION)
    const pinned = buildPreflightCtx({
      args: { command: 'claude', launchAgent: 'claude' },
      prepareClaudeAuth
    })
    const unpinned = buildPreflightCtx({ args: { command: 'zsh' }, prepareClaudeAuth })

    await preparePtyIpcSpawnPreflight(pinned)
    await preparePtyIpcSpawnPreflight(unpinned)

    expect(pinned.args.env?.[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()
    expect(unpinned.args.env?.[CLAUDE_PROFILE_POINTER_ENV]).toBe('/profiles/selected-host')
  })
})
