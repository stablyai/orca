import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { MCP_TOKEN_ENV } from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { ClaudeAgentTeamsService } from '../agent-teams/claude-agent-teams-service'
import type { AgentTeamsTerminalApi } from '../agent-teams/claude-agent-teams-types'
import type * as ShimEnv from './claude-agent-teams-shim-env'
import { terminalCreateTeamAllocation } from './terminal-create-team-allocation'

vi.mock('./claude-agent-teams-shim-env', async (importOriginal) => ({
  ...(await importOriginal<typeof ShimEnv>()),
  ensureClaudeAgentTeamsShimDir: async () => '/shim',
  resolveClaudeAgentTeamsShimBin: () => '/bin/orca'
}))

class InspectableRuntimeService extends OrcaRuntimeService {
  holdsAgentTeamsHandle(handle: string): boolean {
    return this.claudeAgentTeams.holdsHandle(handle)
  }

  getTeamService(): ClaudeAgentTeamsService {
    return this.claudeAgentTeams
  }
}

describe('Claude Agent Teams leader auth', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  it('tells the CLI to drop the inherited OAuth token for a saved account', async () => {
    const runtime = new OrcaRuntimeService(null, undefined, {
      prepareClaudeAuth: async () => ({
        configDir: '/homes/b',
        provenance: 'profile:b',
        envPatch: { CLAUDE_CONFIG_DIR: '/homes/b' }
      })
    })

    const launch = await runtime.prepareClaudeAgentTeamsLeaderForHandle({
      handle: 'term-1',
      baseEnv: { CLAUDE_CODE_OAUTH_TOKEN: 'account-a', ANTHROPIC_AUTH_TOKEN: 'gateway' },
      prepareAuth: true
    })

    expect(launch.envToDelete).toEqual(['CLAUDE_CODE_OAUTH_TOKEN'])
    expect(launch.env).toMatchObject({ CLAUDE_CONFIG_DIR: '/homes/b' })
    expect(launch.env).not.toHaveProperty('CLAUDE_CODE_OAUTH_TOKEN')
  })

  it('returns Claude command override, respects claude-agent-teams precedence, scrubs global proxies, and avoids team leaks on failure', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-claude-teams-cmd-'))
    const wrapper = join(dir, process.platform === 'win32' ? 'hicc.cmd' : 'hicc')
    writeFileSync(wrapper, '#!/bin/sh\n', { mode: 0o755 })
    try {
      const store = partialRuntimeStore({
        getSettings: () => ({
          httpProxyUrl: 'http://127.0.0.1:8080',
          httpProxyBypassRules: 'corp.local',
          agentCmdOverrides: {
            claude: `"${wrapper}" run claude --dangerously-skip-permissions --model sonnet`
          },
          agentDefaultEnv: { claude: { HTTPS_PROXY: 'http://127.0.0.1:8787' } }
        })
      })
      const runtime = new OrcaRuntimeService(store, undefined, {
        prepareClaudeAuth: async () => ({
          configDir: '/homes/b',
          provenance: 'profile:b',
          envPatch: { CLAUDE_CONFIG_DIR: '/homes/b' }
        })
      })

      const launch = await runtime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-1',
        baseEnv: {
          https_proxy: 'http://127.0.0.1:8080',
          ALL_PROXY: 'http://127.0.0.1:8080',
          NO_PROXY: 'corp.local'
        },
        prepareAuth: true
      })

      expect(launch.command).toBe(wrapper)
      expect(launch.prefixArgs).toEqual(['run', 'claude', '--model', 'sonnet'])
      expect(launch.env.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
      expect(launch.env.ALL_PROXY).toBeUndefined()
      expect(launch.envToDelete).toEqual(
        expect.arrayContaining(['https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'NO_PROXY'])
      )

      // claude-agent-teams settings win over claude settings.
      const teamsPrecedenceStore = partialRuntimeStore({
        getSettings: () => ({
          httpProxyUrl: 'http://127.0.0.1:8080',
          agentDefaultEnv: {
            claude: { HTTPS_PROXY: 'http://127.0.0.1:8787' },
            'claude-agent-teams': { https_proxy: 'http://127.0.0.1:7777' }
          }
        })
      })
      const teamsRuntime = new OrcaRuntimeService(teamsPrecedenceStore)
      const teamsLaunch = await teamsRuntime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-2',
        baseEnv: { HTTPS_PROXY: 'http://127.0.0.1:8080' },
        prepareAuth: true
      })
      expect(teamsLaunch.command).toBeUndefined()
      expect(teamsLaunch.env.https_proxy).toBe('http://127.0.0.1:7777')
      expect(teamsLaunch.env.HTTPS_PROXY).toBeUndefined()
      expect(teamsLaunch.envToDelete).toContain('HTTPS_PROXY')

      // Without per-agent proxy settings, carry explicit terminal proxy state and propagate terminal unsets
      // (so teammates do not inherit Orca's process.env.HTTPS_PROXY when the leader unset it).
      vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:9999')
      const noAgentProxyStore = partialRuntimeStore({
        getSettings: () => ({
          httpProxyUrl: 'http://127.0.0.1:8080',
          httpProxyBypassRules: 'corp.local'
        })
      })
      const noAgentProxyRuntime = new OrcaRuntimeService(noAgentProxyStore)
      const untouchedLaunch = await noAgentProxyRuntime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-3',
        baseEnv: { NO_PROXY: 'localhost,127.0.0.1' },
        prepareAuth: true
      })
      expect(untouchedLaunch.env.HTTPS_PROXY).toBeUndefined()
      expect(untouchedLaunch.env.NO_PROXY).toBe('localhost,127.0.0.1')
      expect(untouchedLaunch.envToDelete).toEqual(
        expect.arrayContaining(['HTTPS_PROXY', 'https_proxy', 'no_proxy'])
      )
      expect(untouchedLaunch.envToDelete).not.toContain('NO_PROXY')

      // Per-key proxy ownership: NO_PROXY-only agent override preserves leader terminal's HTTPS_PROXY unset and explicit HTTPS_PROXY.
      const noProxyOnlyRuntime = new OrcaRuntimeService(
        partialRuntimeStore({
          getSettings: () => ({
            agentDefaultEnv: { claude: { NO_PROXY: 'internal.corp' } }
          })
        })
      )
      const unsetWithNoProxy = await noProxyOnlyRuntime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-noproxy-unset',
        baseEnv: {},
        prepareAuth: true
      })
      expect(unsetWithNoProxy.env.NO_PROXY).toBe('internal.corp')
      expect(unsetWithNoProxy.env.HTTPS_PROXY).toBeUndefined()
      expect(unsetWithNoProxy.envToDelete).toEqual(
        expect.arrayContaining(['HTTPS_PROXY', 'https_proxy', 'no_proxy'])
      )
      expect(unsetWithNoProxy.envToDelete).not.toContain('NO_PROXY')

      const explicitWithNoProxy = await noProxyOnlyRuntime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-noproxy-explicit',
        baseEnv: { HTTPS_PROXY: 'http://127.0.0.1:8443' },
        prepareAuth: true
      })
      expect(explicitWithNoProxy.env.HTTPS_PROXY).toBe('http://127.0.0.1:8443')
      expect(explicitWithNoProxy.env.NO_PROXY).toBe('internal.corp')
      expect(explicitWithNoProxy.envToDelete).not.toContain('HTTPS_PROXY')
      expect(explicitWithNoProxy.envToDelete).not.toContain('NO_PROXY')
      vi.unstubAllEnvs()

      // Agent Teams propagates merged agent env keys even when already present in the leader's terminal,
      // keeps MCP relay loopback bypasses when agent settings define NO_PROXY, preserves ordinary Claude options
      // while stripping permission/teammate-mode flags, and withholds host launch settings when includeHostLaunchSettings is false.
      const claudeBin = join(dir, process.platform === 'win32' ? 'claude.cmd' : 'claude')
      writeFileSync(claudeBin, '#!/bin/sh\n', { mode: 0o755 })
      const relayAndFlagsStore = partialRuntimeStore({
        getSettings: () => ({
          agentCmdOverrides: {
            claude: `"${claudeBin}" --dangerously-skip-permissions --allow-dangerously-skip-permissions --permission-mode bypassPermissions --teammate-mode in-process --model opus --settings /tmp/claude.json`
          },
          agentDefaultEnv: {
            'claude-agent-teams': {
              ANTHROPIC_AUTH_TOKEN: 'team-secret',
              HTTPS_PROXY: 'http://127.0.0.1:8787',
              NO_PROXY: 'corp.local',
              no_proxy: 'corp.local'
            }
          }
        })
      })
      const relayRuntime = new OrcaRuntimeService(relayAndFlagsStore)
      const relayLaunch = await relayRuntime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-relay',
        baseEnv: {
          ANTHROPIC_AUTH_TOKEN: 'team-secret',
          [MCP_TOKEN_ENV]: 'relay-tok',
          NO_PROXY: '127.0.0.1,localhost,::1',
          no_proxy: '127.0.0.1,localhost,::1'
        },
        prepareAuth: true
      })
      expect(relayLaunch.command).toBe(claudeBin)
      expect(relayLaunch.prefixArgs).toEqual(['--model', 'opus', '--settings', '/tmp/claude.json'])
      expect(relayLaunch.env.ANTHROPIC_AUTH_TOKEN).toBe('team-secret')
      expect(relayLaunch.env.NO_PROXY).toBe('corp.local,127.0.0.1,localhost,::1')
      expect(relayLaunch.env.no_proxy).toBe('corp.local,127.0.0.1,localhost,::1')
      expect(relayLaunch.envToDelete).not.toContain('NO_PROXY')
      expect(relayLaunch.envToDelete).not.toContain('no_proxy')

      // Paired/remote callers fail closed when host sets a Claude Command override (never silently fall back to stock claude).
      await expect(
        relayRuntime.prepareClaudeAgentTeamsLeaderForHandle({
          handle: 'term-remote',
          baseEnv: {},
          prepareAuth: true,
          includeHostLaunchSettings: false
        })
      ).rejects.toThrow(/Settings -> Agents -> Claude Code -> Command/)

      // Without a Command override, paired/remote callers succeed while withholding host agentDefaultEnv secrets.
      const secretOnlyRuntime = new OrcaRuntimeService(
        partialRuntimeStore({
          getSettings: () => ({
            agentDefaultEnv: { 'claude-agent-teams': { ANTHROPIC_AUTH_TOKEN: 'team-secret' } }
          })
        })
      )
      const remoteLaunch = await secretOnlyRuntime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-remote-ok',
        baseEnv: {},
        prepareAuth: true,
        includeHostLaunchSettings: false
      })
      expect(remoteLaunch.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
      expect(remoteLaunch.command).toBeUndefined()

      // Sleep -> switch account (Account B -> System default) -> wake: account-routing vars stay in team.baseEnv
      // and never enter launch.env / saved launchConfig.agentEnv, while non-account launchAgentEnv keys carry over on wake.
      const sleepRuntime = new InspectableRuntimeService(null)
      const savedRecipeEnv: Record<string, string> = {
        FOO: '1',
        ANTHROPIC_BASE_URL: 'https://gw.example',
        ANTHROPIC_AUTH_TOKEN: 'gw-tok'
      }
      const beforeSleep = await sleepRuntime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-sleep',
        launchAgentEnv: savedRecipeEnv,
        baseEnv: {
          ...savedRecipeEnv,
          CLAUDE_CONFIG_DIR: '/homes/account-b',
          [CLAUDE_INJECTED_CONFIG_DIR_ENV]: '/homes/account-b',
          [CLAUDE_PROFILE_POINTER_ENV]: 'profile:b'
        }
      })
      expect(beforeSleep.env.CLAUDE_CONFIG_DIR).toBeUndefined()
      expect(beforeSleep.env[CLAUDE_INJECTED_CONFIG_DIR_ENV]).toBeUndefined()
      expect(beforeSleep.env[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()
      const captureSplit = (
        handle: string
      ): { splits: { env?: Record<string, string> }[]; api: AgentTeamsTerminalApi } => {
        const splits: { env?: Record<string, string> }[] = []
        const unexpected = (): never => {
          throw new Error('unexpected terminal operation')
        }
        return {
          splits,
          api: {
            allocateTerminalHandle: () => handle,
            splitTerminal: async (_from, opts) => {
              splits.push({ env: opts.env })
              return { handle, tabId: 'tab', paneRuntimeId: 1, leafId: 'leaf' }
            },
            readTerminal: unexpected,
            sendTerminal: unexpected,
            focusTerminal: unexpected,
            closeTerminal: unexpected,
            showTerminal: unexpected
          }
        }
      }
      const beforeCapture = captureSplit('teammate-b')
      await sleepRuntime.getTeamService().handleTmuxCompat(
        {
          teamId: beforeSleep.env.ORCA_AGENT_TEAMS_TEAM_ID!,
          token: beforeSleep.env.ORCA_AGENT_TEAMS_TOKEN!,
          envPane: '%1',
          argv: ['split-window', '-h', '-P', '-F', '#{pane_id}']
        },
        beforeCapture.api
      )
      expect(beforeCapture.splits[0]?.env?.CLAUDE_CONFIG_DIR).toBe('/homes/account-b')
      expect(beforeCapture.splits[0]?.env?.ANTHROPIC_BASE_URL).toBe('https://gw.example')
      expect(beforeCapture.splits[0]?.env?.ANTHROPIC_AUTH_TOKEN).toBe('gw-tok')
      const persistedAfterSleep = { ...savedRecipeEnv, ...beforeSleep.env }
      expect(persistedAfterSleep.CLAUDE_CONFIG_DIR).toBeUndefined()
      // Verify teammate split after switching to System default gets no stale Account B config dir
      // while still inheriting non-account launchAgentEnv gateway keys.
      const wakeCapture = captureSplit('teammate-wake')
      const afterWake = await sleepRuntime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-wake',
        launchAgentEnv: persistedAfterSleep,
        baseEnv: {
          ...persistedAfterSleep,
          [CLAUDE_PROFILE_POINTER_ENV]: 'system'
        }
      })
      await sleepRuntime.getTeamService().handleTmuxCompat(
        {
          teamId: afterWake.env.ORCA_AGENT_TEAMS_TEAM_ID!,
          token: afterWake.env.ORCA_AGENT_TEAMS_TOKEN!,
          envPane: '%1',
          argv: ['split-window', '-h', '-P', '-F', '#{pane_id}']
        },
        wakeCapture.api
      )
      expect(wakeCapture.splits[0]?.env?.CLAUDE_CONFIG_DIR).toBeUndefined()
      expect(wakeCapture.splits[0]?.env?.[CLAUDE_PROFILE_POINTER_ENV]).toBe('system')
      expect(wakeCapture.splits[0]?.env?.ANTHROPIC_BASE_URL).toBe('https://gw.example')
      expect(wakeCapture.splits[0]?.env?.ANTHROPIC_AUTH_TOKEN).toBe('gw-tok')

      // Paired prepareAuth with stale caller CLAUDE_CONFIG_DIR lets freshly prepared auth win in team.baseEnv.
      const pairedAuthRuntime = new InspectableRuntimeService(
        partialRuntimeStore({ getSettings: () => ({}) }),
        undefined,
        {
          prepareClaudeAuth: async () => ({
            configDir: '/homes/account-b',
            envPatch: {
              CLAUDE_CONFIG_DIR: '/homes/account-b',
              [CLAUDE_PROFILE_POINTER_ENV]: 'profile:b'
            },
            provenance: 'profile:b'
          })
        }
      )
      const pairedAuthLaunch = await pairedAuthRuntime.prepareClaudeAgentTeamsLeaderForHandle({
        handle: 'term-paired-auth',
        baseEnv: { CLAUDE_CONFIG_DIR: '/homes/account-a' },
        prepareAuth: true,
        includeHostLaunchSettings: false
      })
      const pairedSplit = captureSplit('teammate-paired')
      await pairedAuthRuntime.getTeamService().handleTmuxCompat(
        {
          teamId: pairedAuthLaunch.env.ORCA_AGENT_TEAMS_TEAM_ID!,
          token: pairedAuthLaunch.env.ORCA_AGENT_TEAMS_TOKEN!,
          envPane: '%1',
          argv: ['split-window', '-h', '-P', '-F', '#{pane_id}']
        },
        pairedSplit.api
      )
      expect(pairedSplit.splits[0]?.env?.CLAUDE_CONFIG_DIR).toBe('/homes/account-b')

      // Native team allocation scrubs conflicting launchConfig.agentEnv proxy aliases and keeps account vars out of plan.env.
      vi.stubEnv('HOME', dir)
      vi.stubEnv('USERPROFILE', dir)
      const allocPlatformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
      const allocService = new ClaudeAgentTeamsService()
      const alloc = terminalCreateTeamAllocation(allocService)
      try {
        const allocated = await alloc.prepare(
          {
            launchConfig: {
              agentArgs: '',
              agentEnv: { https_proxy: 'http://127.0.0.1:9999', CUSTOM_FLAG: '1' }
            },
            command: 'claude',
            claudeAgentTeamsMode: 'native-panes-shim',
            baseEnv: { PATH: '/usr/bin', ORCA_AGENT_TEAMS_SHIM_BIN: '/usr/local/bin/orca' },
            explicitEnv: {
              HTTPS_PROXY: 'http://127.0.0.1:8787',
              CLAUDE_CONFIG_DIR: '/homes/account-b',
              [CLAUDE_INJECTED_CONFIG_DIR_ENV]: '/homes/account-b',
              [CLAUDE_PROFILE_POINTER_ENV]: 'profile:b'
            },
            adoptedBeforeLaunch: null
          },
          'leader-alloc'
        )
        expect(allocated.plan?.env.ORCA_AGENT_TEAMS_TEAM_ID).toBeTruthy()
        expect(allocated.plan?.env.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
        expect(allocated.plan?.env.https_proxy).toBeUndefined()
        expect(allocated.plan?.env.CLAUDE_CONFIG_DIR).toBeUndefined()
        expect(allocated.effectiveLaunchConfig?.agentEnv.CLAUDE_CONFIG_DIR).toBeUndefined()
        expect(allocated.effectiveLaunchConfig?.agentEnv.https_proxy).toBeUndefined()
        expect(allocated.effectiveLaunchConfig?.agentEnv.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
        expect(allocated.effectiveLaunchConfig?.agentEnv.CUSTOM_FLAG).toBe('1')
        expect(allocated.plan?.envToDelete).toContain('https_proxy')
        const allocSplit = captureSplit('teammate-alloc')
        await allocService.handleTmuxCompat(
          {
            teamId: allocated.plan!.env.ORCA_AGENT_TEAMS_TEAM_ID!,
            token: allocated.plan!.env.ORCA_AGENT_TEAMS_TOKEN!,
            envPane: '%1',
            argv: ['split-window', '-h', '-P', '-F', '#{pane_id}']
          },
          allocSplit.api
        )
        expect(allocSplit.splits[0]?.env?.CLAUDE_CONFIG_DIR).toBe('/homes/account-b')
        expect(allocSplit.splits[0]?.env?.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
        expect(allocSplit.splits[0]?.env?.https_proxy).toBeUndefined()

        // Resuming from the saved effectiveLaunchConfig preserves CUSTOM_FLAG and HTTPS_PROXY without reviving https_proxy.
        const resumed = await alloc.prepare(
          {
            launchConfig: allocated.effectiveLaunchConfig,
            command: 'claude',
            claudeAgentTeamsMode: 'native-panes-shim',
            baseEnv: { PATH: '/usr/bin', ORCA_AGENT_TEAMS_SHIM_BIN: '/usr/local/bin/orca' },
            explicitEnv: {},
            adoptedBeforeLaunch: null
          },
          'leader-alloc-resume'
        )
        expect(resumed.plan?.env.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
        expect(resumed.plan?.env.https_proxy).toBeUndefined()
        expect(resumed.effectiveLaunchConfig?.agentEnv.https_proxy).toBeUndefined()
        expect(resumed.effectiveLaunchConfig?.agentEnv.CUSTOM_FLAG).toBe('1')
      } finally {
        alloc.release()
        allocPlatformSpy.mockRestore()
      }

      // Both shell-syntax and unrunnable Command overrides fail closed before registering the leader handle.
      for (const invalidOverride of [
        'ANTHROPIC_BASE_URL=http://127.0.0.1:9000 claude',
        `"${join(dir, 'missing-wrapper')}"`
      ]) {
        const brokenStore = partialRuntimeStore({
          getSettings: () => ({
            agentCmdOverrides: { claude: invalidOverride }
          })
        })
        const brokenRuntime = new InspectableRuntimeService(brokenStore)
        await expect(
          brokenRuntime.prepareClaudeAgentTeamsLeaderForHandle({
            handle: 'term-broken',
            baseEnv: {},
            prepareAuth: true
          })
        ).rejects.toThrow(/Settings -> Agents -> Claude Code -> Command/)
        expect(brokenRuntime.holdsAgentTeamsHandle('term-broken')).toBe(false)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
