import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { structuredAgentLaunchEnv } from '../environment/structured-agent-launch-env'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead,
  type StructuredAgentLaunchSources
} from './structured-agent-launch-composition'

const HOST_CODEX_HOME_A =
  process.platform === 'win32'
    ? 'C:\\orca\\codex-accounts\\acct-1\\home'
    : '/orca/codex-accounts/acct-1/home'
const HOST_CODEX_HOME_B =
  process.platform === 'win32'
    ? 'C:\\orca\\codex-accounts\\acct-2\\home'
    : '/orca/codex-accounts/acct-2/home'

afterEach(() => {
  vi.restoreAllMocks()
})

function makeSources(
  provider: 'claude' | 'codex',
  overrides: Partial<StructuredAgentLaunchSources> = {}
) {
  const definition = provider === 'codex' ? CODEX_STRUCTURED_AGENT : CLAUDE_STRUCTURED_AGENT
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

it('refuses to combine project guidance with another host MCP scope in either launch order', async () => {
  const bot = makeTestBot({ projectId: 'project-a' })
  const { definition, sources, identity } = makeSources('codex', {
    resolveInstructions: async (_record, _cwd, _skills, _eachStart, pin) => {
      pin?.(bot, undefined, {})
      return 'Project A'
    },
    resolveToolServers: async (_record, _cwd, _relays, _token, pin) => {
      pin?.({ ...bot, projectId: 'project-b' })
      return SessionMcpTools.none
    }
  })
  for (const toolsFirst of [false, true]) {
    const launch = composeStructuredLaunch(definition, sources, async (basis) => {
      if (toolsFirst) {
        await basis.toolServers()
        await basis.instructions()
      } else {
        await basis.instructions()
        await basis.toolServers()
      }
      return { launch: {}, env: {}, inheritedEnvToDelete: [] }
    })
    await expect(launch({ identity, spawnToken: 'spawn' })).rejects.toThrow(
      'project changed during launch'
    )
  }
})

describe('structured chat selected CODEX_HOME (#63518)', () => {
  it('injects selected CODEX_HOME for non-Codex spawns, honors explicit overrides, and scrubs stale PTY markers', async () => {
    const base = makeSources('claude', {
      prepareSelectedCodexHomeForChat: async () => HOST_CODEX_HOME_A
    })
    const stalePart = async () => ({
      launch: {},
      env: {
        PATH: '/usr/bin',
        CODEX_HOME: '/inherited/shell-codex',
        ORCA_CODEX_HOME: '/stale/pane-codex'
      },
      inheritedEnvToDelete: []
    })

    // Read-only launch inspection never injects managed CODEX_HOME.
    const read = await composeStructuredLaunchRead(
      base.definition,
      base.sources,
      stalePart
    )(base.identity)
    expect(read.env.CODEX_HOME).toBe('/inherited/shell-codex')

    // Spawn overrides inherited shell CODEX_HOME and strips stale ORCA_CODEX_HOME.
    const spawned = await composeStructuredLaunch(
      base.definition,
      base.sources,
      stalePart
    )({
      identity: base.identity,
      spawnToken: 'spawn-1'
    })
    const childEnv = resolveProviderChildEnv(spawned, {
      CODEX_HOME: '/inherited/shell-codex',
      ORCA_CODEX_HOME: '/stale/pane-codex'
    })
    expect(childEnv.CODEX_HOME).toBe(HOST_CODEX_HOME_A)
    expect(childEnv.ORCA_CODEX_HOME).toBeUndefined()

    // Explicit per-agent Settings env and surviving Bot/Project sessionEnv both win.
    const agentOverride = makeSources('claude', {
      resolveAgentLaunchEnv: () => ({ CODEX_HOME: '/agent-override' }),
      prepareSelectedCodexHomeForChat: async () => HOST_CODEX_HOME_A
    })
    const agentLaunch = await composeStructuredLaunch(
      agentOverride.definition,
      agentOverride.sources,
      async () => ({ launch: {}, env: { CODEX_HOME: '/agent-override' }, inheritedEnvToDelete: [] })
    )({ identity: agentOverride.identity, spawnToken: 'spawn-agent' })
    expect(agentLaunch.env.CODEX_HOME).toBe('/agent-override')

    const projectOverride = makeSources('claude', {
      resolveSessionEnv: async () => ({ CODEX_HOME: '/project-override' }),
      prepareSelectedCodexHomeForChat: async () => HOST_CODEX_HOME_A
    })
    const projectLaunch = await composeStructuredLaunch(
      projectOverride.definition,
      projectOverride.sources,
      async () => ({ launch: {}, env: { PATH: '/usr/bin' }, inheritedEnvToDelete: [] })
    )({ identity: projectOverride.identity, spawnToken: 'spawn-project' })
    expect(projectLaunch.env.CODEX_HOME).toBe('/project-override')

    // Codex chats keep their own CODEX_HOME.
    const codex = makeSources('codex', {
      prepareSelectedCodexHomeForChat: async () => HOST_CODEX_HOME_A
    })
    const codexLaunch = await composeStructuredLaunch(
      codex.definition,
      codex.sources,
      async () => ({
        launch: {},
        env: { CODEX_HOME: '/codex-own-home' },
        inheritedEnvToDelete: []
      })
    )({ identity: codex.identity, spawnToken: 'spawn-codex' })
    expect(codexLaunch.env.CODEX_HOME).toBe('/codex-own-home')

    // System Default strips a matching PTY-inherited ORCA_CODEX_HOME pair, preserves custom CODEX_HOME, and prep errors fail open.
    const systemDefault = makeSources('claude', {
      prepareSelectedCodexHomeForChat: async () => null
    })
    const strippedPair = await composeStructuredLaunch(
      systemDefault.definition,
      systemDefault.sources,
      async () => ({
        launch: {},
        env: { CODEX_HOME: '/stale/pane', ORCA_CODEX_HOME: '/stale/pane' },
        inheritedEnvToDelete: []
      })
    )({ identity: systemDefault.identity, spawnToken: 'spawn-strip' })
    expect(
      resolveProviderChildEnv(strippedPair, {
        CODEX_HOME: '/stale/pane',
        ORCA_CODEX_HOME: '/stale/pane'
      })
    ).not.toHaveProperty('CODEX_HOME')

    const failOpen = makeSources('claude', {
      prepareSelectedCodexHomeForChat: async () => {
        throw new Error('managed home unavailable')
      }
    })
    const failOpenLaunch = await composeStructuredLaunch(
      failOpen.definition,
      failOpen.sources,
      async () => ({ launch: {}, env: { CODEX_HOME: '/user-custom' }, inheritedEnvToDelete: [] })
    )({ identity: failOpen.identity, spawnToken: 'spawn-fail-open' })
    expect(failOpenLaunch.env.CODEX_HOME).toBe('/user-custom')
  })

  it('scopes desktop-pushed CODEX_HOME in structuredAgentLaunchEnv to codex only so WSL overrides win', () => {
    const pushed = {
      CLAUDE_CONFIG_DIR: '/home/dev/.local/share/orca/claude-profiles/c1/home',
      CODEX_HOME: '/home/dev/.local/share/orca/codex-accounts/x1/home'
    }
    const claudeEnv = structuredAgentLaunchEnv(
      'claude',
      { agentDefaultEnv: { claude: { CODEX_HOME: '/explicit/claude-codex' } } },
      pushed,
      'linux'
    )
    const codexEnv = structuredAgentLaunchEnv('codex', {}, pushed, 'linux')

    expect(claudeEnv.CLAUDE_CONFIG_DIR).toBe(pushed.CLAUDE_CONFIG_DIR)
    expect(claudeEnv.CODEX_HOME).toBe('/explicit/claude-codex')
    expect(codexEnv.CODEX_HOME).toBe(pushed.CODEX_HOME)
  })

  it('coalesces host preparation per managed selection, rejects WSL paths on Windows, and reads pushed WSL homes on Linux', async () => {
    let settings: Partial<GlobalSettings> = {
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'wsl-acct' } }
    }
    const store = partialRuntimeStore({ getSettings: () => settings })
    let prepareRuns = 0
    let preparedHome = HOST_CODEX_HOME_A
    const desktopRuntime = new OrcaRuntimeService(store, undefined, {
      prepareCodexStructuredLaunch: async () => {
        prepareRuns += 1
        return preparedHome
      }
    })

    // WSL-only selection never runs host Codex preparation.
    await expect(desktopRuntime.prepareSelectedCodexHomeForChat()).resolves.toBeNull()
    expect(prepareRuns).toBe(0)

    // Ten concurrent and sequential launches for one managed account prepare once.
    settings = {
      activeCodexManagedAccountIdsByRuntime: { host: 'host-acct-1', wsl: {} }
    }
    const burst = await Promise.all(
      Array.from({ length: 10 }, () => desktopRuntime.prepareSelectedCodexHomeForChat())
    )
    expect(burst).toEqual(Array(10).fill(HOST_CODEX_HOME_A))
    await expect(desktopRuntime.prepareSelectedCodexHomeForChat()).resolves.toBe(HOST_CODEX_HOME_A)
    expect(prepareRuns).toBe(1)

    // Switching the host account prepares the new home once.
    preparedHome = HOST_CODEX_HOME_B
    settings = {
      activeCodexManagedAccountIdsByRuntime: { host: 'host-acct-2', wsl: {} }
    }
    await expect(desktopRuntime.prepareSelectedCodexHomeForChat()).resolves.toBe(HOST_CODEX_HOME_B)
    expect(prepareRuns).toBe(2)

    // ABA selection change mid-prep must never cache or return another account's home under A.
    const listeners = new Set<
      (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
    >()
    const managedAccounts = [
      {
        id: 'host-acct-1',
        email: 'a@example.com',
        managedHomePath: HOST_CODEX_HOME_A,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      },
      {
        id: 'host-acct-2',
        email: 'b@example.com',
        managedHomePath: HOST_CODEX_HOME_B,
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }
    ]
    let abaSettings: GlobalSettings = {
      ...getDefaultSettings('/home/user'),
      activeCodexManagedAccountIdsByRuntime: { host: 'host-acct-1', wsl: {} },
      codexManagedAccounts: managedAccounts
    }
    const notifySettings = (updates: Partial<GlobalSettings>) => {
      abaSettings = { ...abaSettings, ...updates }
      for (const listener of listeners) {
        listener(updates, abaSettings)
      }
    }
    // 1. Notified A -> System Default -> A (where first prep returns null) is caught by generation counter.
    let notifiedCall = 0
    const notifiedRuntime = new OrcaRuntimeService(
      partialRuntimeStore({
        getSettings: () => abaSettings,
        onSettingsChanged: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
      }),
      undefined,
      {
        prepareCodexStructuredLaunch: async () => {
          notifiedCall += 1
          if (notifiedCall === 1) {
            notifySettings({ activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} } })
            notifySettings({
              activeCodexManagedAccountIdsByRuntime: { host: 'host-acct-1', wsl: {} }
            })
            return null
          }
          return HOST_CODEX_HOME_A
        }
      }
    )
    await expect(notifiedRuntime.prepareSelectedCodexHomeForChat()).resolves.toBe(HOST_CODEX_HOME_A)
    await expect(notifiedRuntime.prepareSelectedCodexHomeForChat()).resolves.toBe(HOST_CODEX_HOME_A)
    expect(notifiedCall).toBe(2)

    // 2. Silent A -> B -> A (no listener fired) returning B's home is caught by expected-home check.
    let silentCall = 0
    const silentRuntime = new OrcaRuntimeService(
      partialRuntimeStore({
        getSettings: () => ({
          activeCodexManagedAccountIdsByRuntime: { host: 'host-acct-1', wsl: {} },
          codexManagedAccounts: managedAccounts
        })
      }),
      undefined,
      {
        resolveCodexStructuredLaunchHome: () => HOST_CODEX_HOME_A,
        prepareCodexStructuredLaunch: async () => {
          silentCall += 1
          return silentCall === 1 ? HOST_CODEX_HOME_B : HOST_CODEX_HOME_A
        }
      }
    )
    await expect(silentRuntime.prepareSelectedCodexHomeForChat()).resolves.toBe(HOST_CODEX_HOME_A)
    await expect(silentRuntime.prepareSelectedCodexHomeForChat()).resolves.toBe(HOST_CODEX_HOME_A)
    expect(silentCall).toBe(2)

    // Cross-platform boundary: Windows host never receives a WSL UNC or Linux path.
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    preparedHome =
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.local\\share\\orca\\codex-accounts\\a\\home'
    settings = {
      activeCodexManagedAccountIdsByRuntime: { host: 'host-acct-unc', wsl: {} }
    }
    await expect(desktopRuntime.prepareSelectedCodexHomeForChat()).resolves.toBeNull()

    preparedHome = '/home/dev/.local/share/orca/codex-accounts/a/home'
    settings = {
      activeCodexManagedAccountIdsByRuntime: { host: 'host-acct-posix', wsl: {} }
    }
    await expect(desktopRuntime.prepareSelectedCodexHomeForChat()).resolves.toBeNull()

    // WSL guest orcad (Linux, no local account services) reads the desktop-pushed Linux path.
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const wslRuntime = new OrcaRuntimeService(store)
    wslRuntime.setHostAccountLaunchEnv({
      wslDistro: 'Ubuntu',
      claude: {
        CLAUDE_CONFIG_DIR: '/home/dev/.local/share/orca/claude-profiles/c1/home',
        CODEX_HOME: '/home/dev/.local/share/orca/codex-accounts/wsl-1/home'
      },
      terminal: {
        CODEX_HOME: '/home/dev/.local/share/orca/codex-accounts/wsl-1/home'
      }
    })
    await expect(wslRuntime.prepareSelectedCodexHomeForChat()).resolves.toBe(
      '/home/dev/.local/share/orca/codex-accounts/wsl-1/home'
    )
  })
})
