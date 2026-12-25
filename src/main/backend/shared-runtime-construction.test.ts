import { describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import { StatsCollector } from '../stats/collector'
import { partialRuntimeStore } from '../runtime/construction/test-context/runtime-store-partial-fixture'
import {
  attachSharedRuntimeHostPorts,
  bindSharedRuntimeAgentHooks,
  buildSharedRuntimeConstructionDeps,
  configureSharedCloudServices,
  createSharedOrcaRuntime
} from './shared-runtime-construction'

function makeStore() {
  return partialRuntimeStore({
    getSettings: () => ({})
  })
}

describe('shared-runtime-construction', () => {
  it('defaults headless hosts to blocked desktop window status and Setup title', () => {
    const store = makeStore()
    const hookServer = new AgentHookServer()
    const options = {
      store,
      stats: new StatsCollector(),
      agentHookServer: hookServer
    }

    const { deps } = buildSharedRuntimeConstructionDeps(options)
    expect(deps.getDesktopWindowStatus?.()).toBe('blocked')
    expect(deps.attestAgentHookCompatibilityAuthority).toBeUndefined()
    expect(deps.onTerminalSideEffects).toBeUndefined()

    const { runtime } = createSharedOrcaRuntime(options)
    expect(runtime.getSetupTerminalTitle()).toBe('Setup')
  })

  it('names a headless server when its own gate refuses a publish', async () => {
    const settings = { machineName: 'build-box', artifactSharingEnabled: false }
    const { runtime } = createSharedOrcaRuntime({
      store: partialRuntimeStore({ getSettings: () => settings }),
      stats: new StatsCollector(),
      agentHookServer: new AgentHookServer()
    })
    configureSharedCloudServices(runtime, {
      userDataPath: '/unused',
      isPackaged: true,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only these fields.
      getSettings: () => settings as never
    })

    await expect(
      runtime.artifacts.share({
        sourceKey: '/r.md',
        fileName: 'r.md',
        content: '# R\n',
        contentType: 'text/markdown'
      })
    ).rejects.toMatchObject({
      message: 'Publishing is off for build-box.',
      data: {
        nextSteps: [
          'In Orca Settings > Artifacts, select build-box and turn on "Allow publishing public artifact links".',
          'Run the command again.'
        ]
      }
    })
  })

  it('wires desktop host ports, compatibility authority, and appearance subscription', () => {
    const store = makeStore()
    const hookServer = new AgentHookServer()
    const sendTerminalSideEffects = vi.fn()
    const attachBrowserHost = vi.fn()
    const themeListeners: (() => void)[] = []
    let dark = false

    const desktopHost = {
      getSetupTerminalTitle: () => 'Localized Setup',
      getDesktopWindowStatus: () => 'openable' as const,
      sendTerminalSideEffects,
      attachBrowserHost,
      systemAppearance: {
        prefersDark: () => dark,
        onUpdated: (changed: () => void) => {
          themeListeners.push(changed)
        }
      }
    }

    const options = {
      store,
      stats: new StatsCollector(),
      agentHookServer: hookServer,
      attestAgentHookCompatibilityAuthority: true,
      servedOrcaProfileId: 'profile-1',
      desktopHost
    }

    const { deps } = buildSharedRuntimeConstructionDeps(options)
    expect(deps.getDesktopWindowStatus?.()).toBe('openable')
    expect(deps.onTerminalSideEffects).toBe(sendTerminalSideEffects)
    expect(deps.attestAgentHookCompatibilityAuthority).toBeTypeOf('function')

    const { runtime, observedPaneIdentities } = createSharedOrcaRuntime(options)
    expect(runtime.getSetupTerminalTitle()).toBe('Localized Setup')

    const matcherSpy = vi.spyOn(hookServer, 'setCliWriterExecutionMatcher')
    const holdsSpy = vi.spyOn(hookServer, 'setClaudePermissionHolds')
    const unbindHooks = bindSharedRuntimeAgentHooks(runtime, hookServer, observedPaneIdentities)
    expect(matcherSpy).toHaveBeenCalledWith(observedPaneIdentities, runtime)
    expect(holdsSpy).toHaveBeenCalledWith(runtime.terminalWorkerApprovals)
    unbindHooks()

    attachSharedRuntimeHostPorts(runtime, {
      desktopHost
    })
    expect(attachBrowserHost).toHaveBeenCalledWith(runtime)
    expect(themeListeners).toHaveLength(1)
    dark = true
    themeListeners[0]()
  })
})
