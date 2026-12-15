import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeRuntimeAuthPreparation } from '../../../claude-accounts/runtime-auth/runtime-auth-types'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { PI_RPC_AGENT } from '../../../pi/rpc-agent-definition'
import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { structuredAgentLaunchEnv } from '../environment/structured-agent-launch-env'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead,
  type StructuredAgentLaunchSources
} from './structured-agent-launch-composition'

const HOST_CLAUDE_HOME_A =
  process.platform === 'win32'
    ? 'C:\\orca\\claude-profiles\\acct-1\\home'
    : '/orca/claude-profiles/acct-1/home'
const HOST_CLAUDE_HOME_B =
  process.platform === 'win32'
    ? 'C:\\orca\\claude-profiles\\acct-2\\home'
    : '/orca/claude-profiles/acct-2/home'
const HOST_CLAUDE_POINTER =
  process.platform === 'win32'
    ? 'C:\\orca\\claude-profiles\\selected-host'
    : '/orca/claude-profiles/selected-host'

const CLAUDE_CONFIG_DIR_ENV = 'CLAUDE_CONFIG_DIR'

function selectedClaudeEnv(home: string, pointer = HOST_CLAUDE_POINTER): Record<string, string> {
  return {
    [CLAUDE_CONFIG_DIR_ENV]: home,
    [CLAUDE_PROFILE_POINTER_ENV]: pointer,
    [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home
  }
}

const DEFINITIONS = {
  pi: PI_RPC_AGENT,
  codex: CODEX_STRUCTURED_AGENT,
  claude: CLAUDE_STRUCTURED_AGENT
} as const

function makeSources(
  provider: keyof typeof DEFINITIONS,
  overrides: Partial<StructuredAgentLaunchSources> = {}
) {
  const definition = DEFINITIONS[provider]
  const record = {
    ...agentSessionRecordFixture(),
    provider,
    providerHandleChain: [],
    accountHome: agentSessionAccountHome(definition, `/homes/${provider}`)
  }
  const sources: StructuredAgentLaunchSources = {
    store: {
      selectWritableRecord: () => ({ kind: 'writable', record }),
      requireWritableRecord: () => record,
      pinLaunchDirectory: async () => record
    },
    resolveWorkspacePath: async () => '/workspace',
    resolveBaseEnvironment: async () => ({ PATH: '/usr/bin' }),
    resolveAgentEnvironment: async () => ({ PATH: '/usr/bin' }),
    ...overrides
  }
  const identity = {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    hostId: record.location.executionHostId,
    agent: provider,
    providerHandle: null
  }
  return { definition, sources, identity }
}

function claudeAccount(id: string, home: string): ClaudeManagedAccount {
  return {
    id,
    email: `${id}@example.test`,
    managedAuthPath: home,
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

afterEach(() => {
  installClaudeProfileRouter(undefined)
  vi.restoreAllMocks()
})

describe('structured chat selected Claude account env (#69612)', () => {
  it('injects selected Claude env for non-Claude spawns, honors explicit overrides, and scrubs stale markers on System default', async () => {
    const base = makeSources('pi', {
      prepareSelectedClaudeEnvForChat: async () => selectedClaudeEnv(HOST_CLAUDE_HOME_A)
    })
    const stalePart = async () => ({
      launch: {},
      env: {
        PATH: '/usr/bin',
        [CLAUDE_CONFIG_DIR_ENV]: '/inherited/shell-claude',
        [CLAUDE_INJECTED_CONFIG_DIR_ENV]: '/stale/pane-claude',
        [CLAUDE_PROFILE_POINTER_ENV]: '/stale/pane-pointer',
        [CLAUDE_USER_CONFIG_DIR_ENV]: '/stale/user-claude'
      },
      inheritedEnvToDelete: []
    })

    // Read-only launch inspection never injects the selected Claude account env.
    const read = await composeStructuredLaunchRead(
      base.definition,
      base.sources,
      stalePart
    )(base.identity)
    expect(read.env[CLAUDE_CONFIG_DIR_ENV]).toBe('/inherited/shell-claude')

    // Spawn overrides inherited shell Claude env and strips stale Orca markers.
    const spawned = await composeStructuredLaunch(
      base.definition,
      base.sources,
      stalePart
    )({
      identity: base.identity,
      spawnToken: 'spawn-1'
    })
    const childEnv = resolveProviderChildEnv(spawned, {
      [CLAUDE_CONFIG_DIR_ENV]: '/inherited/shell-claude',
      [CLAUDE_INJECTED_CONFIG_DIR_ENV]: '/stale/pane-claude',
      [CLAUDE_PROFILE_POINTER_ENV]: '/stale/pane-pointer',
      [CLAUDE_USER_CONFIG_DIR_ENV]: '/stale/user-claude'
    })
    expect(childEnv[CLAUDE_CONFIG_DIR_ENV]).toBe(HOST_CLAUDE_HOME_A)
    expect(childEnv[CLAUDE_PROFILE_POINTER_ENV]).toBe(HOST_CLAUDE_POINTER)
    expect(childEnv[CLAUDE_INJECTED_CONFIG_DIR_ENV]).toBe(HOST_CLAUDE_HOME_A)
    expect(childEnv[CLAUDE_USER_CONFIG_DIR_ENV]).toBeUndefined()

    // Explicit per-agent Settings env wins and does not prepare the selected account.
    let agentPrepareCalls = 0
    const agentOverride = makeSources('pi', {
      resolveAgentLaunchEnv: () => ({ [CLAUDE_CONFIG_DIR_ENV]: '/agent-override' }),
      resolveAgentEnvironment: async () => ({
        PATH: '/usr/bin',
        [CLAUDE_CONFIG_DIR_ENV]: '/agent-override'
      }),
      prepareSelectedClaudeEnvForChat: async () => {
        agentPrepareCalls += 1
        return selectedClaudeEnv(HOST_CLAUDE_HOME_A)
      }
    })
    const agentLaunch = await composeStructuredLaunch(
      agentOverride.definition,
      agentOverride.sources,
      async () => ({
        launch: {},
        env: {
          [CLAUDE_CONFIG_DIR_ENV]: '/agent-override',
          [CLAUDE_PROFILE_POINTER_ENV]: '/stale/pane-pointer'
        },
        inheritedEnvToDelete: []
      })
    )({ identity: agentOverride.identity, spawnToken: 'spawn-agent' })
    expect(agentLaunch.env[CLAUDE_CONFIG_DIR_ENV]).toBe('/agent-override')
    expect(agentLaunch.env[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()
    expect(agentPrepareCalls).toBe(0)

    // Surviving project/bot sessionEnv wins too.
    const projectOverride = makeSources('pi', {
      resolveSessionEnv: async () => ({ [CLAUDE_CONFIG_DIR_ENV]: '/project-override' }),
      prepareSelectedClaudeEnvForChat: async () => selectedClaudeEnv(HOST_CLAUDE_HOME_A)
    })
    const projectLaunch = await composeStructuredLaunch(
      projectOverride.definition,
      projectOverride.sources,
      async () => ({ launch: {}, env: { PATH: '/usr/bin' }, inheritedEnvToDelete: [] })
    )({ identity: projectOverride.identity, spawnToken: 'spawn-project' })
    expect(projectLaunch.env[CLAUDE_CONFIG_DIR_ENV]).toBe('/project-override')

    // Codex chats are non-Claude and get the selected Claude env beside their own CODEX_HOME.
    const codex = makeSources('codex', {
      prepareSelectedClaudeEnvForChat: async () => selectedClaudeEnv(HOST_CLAUDE_HOME_A)
    })
    const codexLaunch = await composeStructuredLaunch(
      codex.definition,
      codex.sources,
      async () => ({
        launch: {},
        env: { PATH: '/usr/bin', CODEX_HOME: '/codex-own-home' },
        inheritedEnvToDelete: []
      })
    )({ identity: codex.identity, spawnToken: 'spawn-codex' })
    expect(codexLaunch.env.CODEX_HOME).toBe('/codex-own-home')
    expect(codexLaunch.env[CLAUDE_CONFIG_DIR_ENV]).toBe(HOST_CLAUDE_HOME_A)
    expect(codexLaunch.env[CLAUDE_INJECTED_CONFIG_DIR_ENV]).toBe(HOST_CLAUDE_HOME_A)

    // Claude's own chats keep their own launch account env.
    let claudePrepareCalls = 0
    const claude = makeSources('claude', {
      prepareSelectedClaudeEnvForChat: async () => {
        claudePrepareCalls += 1
        return selectedClaudeEnv(HOST_CLAUDE_HOME_A)
      }
    })
    const claudeLaunch = await composeStructuredLaunch(
      claude.definition,
      claude.sources,
      async () => ({
        launch: {},
        env: {
          PATH: '/usr/bin',
          [CLAUDE_CONFIG_DIR_ENV]: '/claude-own-home',
          [CLAUDE_PROFILE_POINTER_ENV]: '/claude-own-pointer'
        },
        inheritedEnvToDelete: []
      })
    )({ identity: claude.identity, spawnToken: 'spawn-claude' })
    expect(claudeLaunch.env[CLAUDE_CONFIG_DIR_ENV]).toBe('/claude-own-home')
    expect(claudeLaunch.env[CLAUDE_PROFILE_POINTER_ENV]).toBe('/claude-own-pointer')
    expect(claudePrepareCalls).toBe(0)

    // System Default strips a matching PTY-inherited Orca-injected pair and preserves custom config.
    const systemDefault = makeSources('pi', {
      prepareSelectedClaudeEnvForChat: async () => null
    })
    const strippedPair = await composeStructuredLaunch(
      systemDefault.definition,
      systemDefault.sources,
      async () => ({
        launch: {},
        env: {
          [CLAUDE_CONFIG_DIR_ENV]: HOST_CLAUDE_HOME_B,
          [CLAUDE_INJECTED_CONFIG_DIR_ENV]: HOST_CLAUDE_HOME_B,
          [CLAUDE_PROFILE_POINTER_ENV]: HOST_CLAUDE_POINTER
        },
        inheritedEnvToDelete: []
      })
    )({ identity: systemDefault.identity, spawnToken: 'spawn-strip' })
    expect(strippedPair.env[CLAUDE_CONFIG_DIR_ENV]).toBeUndefined()
    expect(strippedPair.env[CLAUDE_INJECTED_CONFIG_DIR_ENV]).toBeUndefined()
    expect(strippedPair.env[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()

    const restoredUser = await composeStructuredLaunch(
      systemDefault.definition,
      systemDefault.sources,
      async () => ({
        launch: {},
        env: {
          [CLAUDE_CONFIG_DIR_ENV]: HOST_CLAUDE_HOME_B,
          [CLAUDE_INJECTED_CONFIG_DIR_ENV]: HOST_CLAUDE_HOME_B,
          [CLAUDE_PROFILE_POINTER_ENV]: HOST_CLAUDE_POINTER,
          [CLAUDE_USER_CONFIG_DIR_ENV]: '/home/user/.claude-work'
        },
        inheritedEnvToDelete: []
      })
    )({ identity: systemDefault.identity, spawnToken: 'spawn-restore' })
    expect(restoredUser.env[CLAUDE_CONFIG_DIR_ENV]).toBe('/home/user/.claude-work')
    expect(restoredUser.env[CLAUDE_USER_CONFIG_DIR_ENV]).toBeUndefined()
    expect(restoredUser.env[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()

    const customConfig = await composeStructuredLaunch(
      systemDefault.definition,
      systemDefault.sources,
      async () => ({
        launch: {},
        env: {
          [CLAUDE_CONFIG_DIR_ENV]: '/user-custom',
          [CLAUDE_PROFILE_POINTER_ENV]: HOST_CLAUDE_POINTER
        },
        inheritedEnvToDelete: []
      })
    )({ identity: systemDefault.identity, spawnToken: 'spawn-custom' })
    expect(customConfig.env[CLAUDE_CONFIG_DIR_ENV]).toBe('/user-custom')
    expect(customConfig.env[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()

    // Preparation failures fail open and log without blocking launch.
    const warn = vi.fn()
    const failOpen = makeSources('pi', {
      logger: { warn },
      prepareSelectedClaudeEnvForChat: async () => {
        throw new Error('managed profile unavailable')
      }
    })
    const failOpenLaunch = await composeStructuredLaunch(
      failOpen.definition,
      failOpen.sources,
      async () => ({
        launch: {},
        env: { [CLAUDE_CONFIG_DIR_ENV]: '/user-custom' },
        inheritedEnvToDelete: []
      })
    )({ identity: failOpen.identity, spawnToken: 'spawn-fail-open' })
    expect(failOpenLaunch.env[CLAUDE_CONFIG_DIR_ENV]).toBe('/user-custom')
    expect(warn).toHaveBeenCalledWith(
      'selected Claude account env could not be prepared for chat launch',
      expect.objectContaining({ scope: 'structured-launch-claude-env', agent: 'pi' })
    )
  })

  it('scopes desktop-pushed Claude account env to Claude so non-Claude chats get it at spawn composition', () => {
    const pushed = {
      [CLAUDE_CONFIG_DIR_ENV]: HOST_CLAUDE_HOME_A,
      [CLAUDE_INJECTED_CONFIG_DIR_ENV]: HOST_CLAUDE_HOME_A,
      [CLAUDE_PROFILE_POINTER_ENV]: '~/.local/share/orca/claude-profiles/selected-wsl-test',
      CODEX_HOME: '/home/dev/.local/share/orca/codex-accounts/x1/home'
    }
    const claudeEnv = structuredAgentLaunchEnv('claude', {}, pushed, 'linux')
    const codexEnv = structuredAgentLaunchEnv('codex', {}, pushed, 'linux')
    const piEnv = structuredAgentLaunchEnv('pi', {}, pushed, 'linux')
    const piOverride = structuredAgentLaunchEnv(
      'pi',
      { agentDefaultEnv: { pi: { [CLAUDE_CONFIG_DIR_ENV]: '/explicit/pi-claude' } } },
      pushed,
      'linux'
    )

    expect(claudeEnv[CLAUDE_CONFIG_DIR_ENV]).toBe(HOST_CLAUDE_HOME_A)
    expect(claudeEnv[CLAUDE_PROFILE_POINTER_ENV]).toBe(pushed[CLAUDE_PROFILE_POINTER_ENV])
    expect(codexEnv.CODEX_HOME).toBe(pushed.CODEX_HOME)
    expect(codexEnv).not.toHaveProperty(CLAUDE_CONFIG_DIR_ENV)
    expect(codexEnv).not.toHaveProperty(CLAUDE_PROFILE_POINTER_ENV)
    expect(piEnv).not.toHaveProperty(CLAUDE_CONFIG_DIR_ENV)
    expect(piEnv).not.toHaveProperty(CLAUDE_INJECTED_CONFIG_DIR_ENV)
    expect(piEnv).not.toHaveProperty(CLAUDE_PROFILE_POINTER_ENV)
    expect(piEnv).not.toHaveProperty('CODEX_HOME')
    expect(piOverride[CLAUDE_CONFIG_DIR_ENV]).toBe('/explicit/pi-claude')
    expect(piOverride).not.toHaveProperty(CLAUDE_PROFILE_POINTER_ENV)
  })

  it('coalesces host Claude preparation per managed selection, switches accounts, guards ABA, and reads pushed WSL env', async () => {
    const settings: GlobalSettings = {
      ...getDefaultSettings('/home/user'),
      claudeManagedAccounts: [
        claudeAccount('acct-1', HOST_CLAUDE_HOME_A),
        claudeAccount('acct-2', HOST_CLAUDE_HOME_B)
      ],
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'wsl-acct' } }
    }
    let routedHome: string | null = HOST_CLAUDE_HOME_A
    const router = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: '/orca-data',
      userHome: '/home/user',
      env: {}
    })
    const prepareLaunch = vi.spyOn(router, 'prepareLaunch').mockImplementation(async () => {
      if (routedHome === null) {
        return {
          configDir: '/home/user/.claude',
          provenance: 'system',
          envPatch: { [CLAUDE_PROFILE_POINTER_ENV]: HOST_CLAUDE_POINTER }
        } satisfies ClaudeRuntimeAuthPreparation
      }
      return {
        configDir: routedHome,
        provenance: 'profile:acct',
        envPatch: selectedClaudeEnv(routedHome)
      } satisfies ClaudeRuntimeAuthPreparation
    })
    vi.spyOn(router, 'routedHome').mockImplementation(() => routedHome)
    installClaudeProfileRouter(router)
    const store = partialRuntimeStore({ getSettings: () => settings })
    const desktopRuntime = new OrcaRuntimeService(store)

    // WSL-only selection never runs host Claude preparation.
    await expect(desktopRuntime.prepareSelectedClaudeEnvForChat()).resolves.toBeNull()
    expect(prepareLaunch).not.toHaveBeenCalled()

    // Ten concurrent and sequential launches for one managed account prepare once.
    settings.activeClaudeManagedAccountIdsByRuntime = { host: 'acct-1', wsl: {} }
    const burst = await Promise.all(
      Array.from({ length: 10 }, () => desktopRuntime.prepareSelectedClaudeEnvForChat())
    )
    expect(burst).toEqual(Array(10).fill(selectedClaudeEnv(HOST_CLAUDE_HOME_A)))
    await expect(desktopRuntime.prepareSelectedClaudeEnvForChat()).resolves.toEqual(
      selectedClaudeEnv(HOST_CLAUDE_HOME_A)
    )
    expect(prepareLaunch).toHaveBeenCalledTimes(1)

    // Switching the host account prepares the new env once.
    routedHome = HOST_CLAUDE_HOME_B
    settings.activeClaudeManagedAccountIdsByRuntime = { host: 'acct-2', wsl: {} }
    await expect(desktopRuntime.prepareSelectedClaudeEnvForChat()).resolves.toEqual(
      selectedClaudeEnv(HOST_CLAUDE_HOME_B)
    )
    expect(prepareLaunch).toHaveBeenCalledTimes(2)

    // System Default injects nothing and clears a stale cached account env.
    routedHome = null
    settings.activeClaudeManagedAccountIdsByRuntime = { host: 'acct-1', wsl: {} }
    await expect(desktopRuntime.prepareSelectedClaudeEnvForChat()).resolves.toBeNull()
    routedHome = HOST_CLAUDE_HOME_A
    await expect(desktopRuntime.prepareSelectedClaudeEnvForChat()).resolves.toEqual(
      selectedClaudeEnv(HOST_CLAUDE_HOME_A)
    )

    // A silent A -> B -> A switch mid-prep must not return or cache B's env under A.
    const abaRouter = new ClaudeProfileRouter({
      getSettings: () => settings,
      dataRoot: '/orca-data-aba',
      userHome: '/home/user',
      env: {}
    })
    let abaCalls = 0
    const abaPrepare = vi.spyOn(abaRouter, 'prepareLaunch').mockImplementation(async () => {
      abaCalls += 1
      return {
        configDir: HOST_CLAUDE_HOME_A,
        provenance: 'profile:acct-1',
        envPatch: selectedClaudeEnv(abaCalls === 1 ? HOST_CLAUDE_HOME_B : HOST_CLAUDE_HOME_A)
      } satisfies ClaudeRuntimeAuthPreparation
    })
    vi.spyOn(abaRouter, 'routedHome').mockImplementation(() => HOST_CLAUDE_HOME_A)
    installClaudeProfileRouter(abaRouter)
    const abaRuntime = new OrcaRuntimeService(store)
    await expect(abaRuntime.prepareSelectedClaudeEnvForChat()).resolves.toEqual(
      selectedClaudeEnv(HOST_CLAUDE_HOME_A)
    )
    await expect(abaRuntime.prepareSelectedClaudeEnvForChat()).resolves.toEqual(
      selectedClaudeEnv(HOST_CLAUDE_HOME_A)
    )
    expect(abaPrepare).toHaveBeenCalledTimes(2)

    // A WSL guest host has no local account services; it reads the desktop-pushed Claude env.
    installClaudeProfileRouter(undefined)
    const wslRuntime = new OrcaRuntimeService(
      partialRuntimeStore({
        getSettings: () => ({
          activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'wsl-acct' } }
        })
      })
    )
    const pushedPointer = '~/.local/share/orca/claude-profiles/selected-wsl-test'
    const pushedHome = '/home/dev/.local/share/orca/claude-profiles/c1/home'
    wslRuntime.setHostAccountLaunchEnv({
      wslDistro: 'Ubuntu',
      claude: {
        [CLAUDE_PROFILE_POINTER_ENV]: pushedPointer,
        [CLAUDE_CONFIG_DIR_ENV]: pushedHome,
        [CLAUDE_INJECTED_CONFIG_DIR_ENV]: pushedHome,
        CODEX_HOME: '/home/dev/.local/share/orca/codex-accounts/wsl-1/home'
      },
      terminal: {
        [CLAUDE_PROFILE_POINTER_ENV]: pushedPointer,
        [CLAUDE_CONFIG_DIR_ENV]: '/home/dev/should/not/leak',
        CODEX_HOME: '/home/dev/.local/share/orca/codex-accounts/wsl-1/home'
      }
    })
    await expect(wslRuntime.prepareSelectedClaudeEnvForChat()).resolves.toEqual({
      [CLAUDE_CONFIG_DIR_ENV]: pushedHome,
      [CLAUDE_PROFILE_POINTER_ENV]: pushedPointer,
      [CLAUDE_INJECTED_CONFIG_DIR_ENV]: pushedHome
    })

    wslRuntime.setHostAccountLaunchEnv({
      wslDistro: 'Ubuntu',
      claude: { [CLAUDE_PROFILE_POINTER_ENV]: pushedPointer },
      terminal: { [CLAUDE_PROFILE_POINTER_ENV]: pushedPointer }
    })
    await expect(wslRuntime.prepareSelectedClaudeEnvForChat()).resolves.toBeNull()
  })
})
